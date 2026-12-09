import { IconName } from "@destack/icon/name";
import { Condition, type OpenCondition, OrderBy } from "@destack/db";
import { Measure } from "@destack/sync";
import { Message } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { type JsonObject, present, schema } from "@destack/schema";
import { ObjectLayout } from "../layout/layout.ts";

/** Which finished objects a view shows: all, those of the past day, week or month, or none. */
export const ObjectCompleted = schema.enum(["all", "day", "week", "month", "none"]);
/** Which objects in a final state a view shows. */
export type ObjectCompleted = schema.Infer<typeof ObjectCompleted>;

/** A view's name: lowercase words joined by hyphens, as deep links and flags write it. */
export const ObjectViewName = schema.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/** The keys of some groups of a view's objects. */
export const ObjectGroupKeys = schema.array(schema.string()).readonly();

/** One way of looking at a type's objects: a filter, an order, groups, a layout and fields. */
const viewShape = schema.object({
    /** The view's name, such as `board-by-state`, which flags and deep links pick it by. */
    name: ObjectViewName,
    /** The view's title as people read it, such as Board by state. */
    title: Message,
    /** The icon beside the view's title, such as in a view switcher. */
    icon: IconName.exactOptional(),
    /** One sentence on what the view shows. */
    description: Message.exactOptional(),
    /** The condition the objects shown meet, every object when absent. */
    where: Condition.schema.exactOptional(),
    /** How the objects sort within their groups. */
    orderBy: OrderBy.schema.exactOptional(),
    /** The fields grouping the objects, outer first, such as status then assignee. */
    groupBy: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** Whether the groups without objects show. */
    hasEmptyGroups: schema.boolean().exactOptional(),
    /** Whether objects nested in others show under them, else only the top ones show. */
    hasNested: schema.boolean().exactOptional(),
    /** How the objects draw. */
    layout: ObjectLayout,
    /** The fields shown beside the title, the layout's default when absent. */
    fields: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** The groups folded to their headings, by their keys. */
    collapsed: ObjectGroupKeys.exactOptional(),
    /** The totals of each group and of the view, by name, such as the sum of the estimates. */
    totals: schema.record(schema.string().min(1), Measure).exactOptional(),
    /** The fields whose values count the objects beside them, each value picking a filter. */
    facets: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** Which objects in a final state show, all of them when absent. */
    completed: ObjectCompleted.exactOptional(),
});

/** One way of looking at a type's objects, a board grouping them by a field. */
const objectView = viewShape.refine(isBoardGrouped, {
    message: "a board view groups its objects by a field",
});
/** One way of looking at a type's objects. */
export type ObjectView = schema.Infer<typeof objectView>;

/** How a person arranges a view: how it groups, orders, draws and folds, in place of its own. */
const arrangementShape = viewShape.pick({
    orderBy: true,
    groupBy: true,
    hasEmptyGroups: true,
    hasNested: true,
    layout: true,
    fields: true,
    collapsed: true,
    totals: true,
    facets: true,
    completed: true,
});
/** How a person arranges a view. */
export type ObjectViewArrangement = schema.Infer<typeof arrangementShape>;

/** How a person arranges a view, in place of the view's own grouping, order, layout and folds. */
export const ObjectViewArrangement = Object.assign(arrangementShape, {
    /** Read a view's own arrangement. */
    of(view: ObjectView): ObjectViewArrangement {
        const {
            orderBy,
            groupBy,
            hasEmptyGroups,
            hasNested,
            layout,
            fields,
            collapsed,
            totals,
            facets,
            completed,
        } = view;

        return arrangementShape.parse(
            schema.defined({
                orderBy,
                groupBy,
                hasEmptyGroups,
                hasNested,
                layout,
                fields,
                collapsed,
                totals,
                facets,
                completed,
            }),
        );
    },

    /** Arrange a view as a person did, replacing all of its own arrangement. */
    apply(view: ObjectView, arrangement: ObjectViewArrangement): ObjectView {
        const { name, title, icon, description, where } = view;

        return objectView.parse(
            schema.defined({ name, title, icon, description, where, ...arrangement }),
        );
    },
});

/** An object's row: its fields, with its identifier and scope. */
export type ObjectRow = JsonObject & { readonly id: string; readonly scope: string };

/** The values a view's field groups by in order, or the objects they refer to, or none. */
export type ObjectGroupListing = readonly (string | number)[] | readonly JsonObject[] | undefined;

/** One group of a view's objects: a value of a field, its objects, and the groups inside it. */
export class ObjectGroup<Row extends JsonObject = ObjectRow> {
    /** The field it groups by, null for the one group of a view grouping none. */
    readonly by: string | null;
    /** The value, null for the objects without one of the listed values. */
    readonly value: string | number | null;
    /** The objects with the value. */
    readonly rows: readonly Row[];
    /** The object the value refers to, for a group by a reference, else none. */
    readonly object: JsonObject | undefined;
    /** The group it is in, none for a group of the view's first field. */
    readonly outer: ObjectGroup<Row> | undefined;
    /** The groups of its objects by the view's next field, none without one. */
    readonly groups: readonly ObjectGroup<Row>[];

    /** Create a group inside an outer one or none, grouping its objects further as given. */
    constructor(
        group: Pick<ObjectGroup<Row>, "by" | "value" | "rows" | "object" | "outer">,
        inner: (group: ObjectGroup<Row>) => readonly ObjectGroup<Row>[] = () => [],
    ) {
        // take the group's value and objects, then group its objects further
        this.by = group.by;
        this.value = group.value;
        this.rows = group.rows;
        this.object = group.object;
        this.outer = group.outer;
        this.groups = inner(this);
    }

    /** Create the one group of a view grouping none. */
    static all<Row extends JsonObject>(rows: readonly Row[]): ObjectGroup<Row> {
        return new ObjectGroup({
            by: null,
            value: null,
            rows,
            object: undefined,
            outer: undefined,
        });
    }

    /** List the values of the groups inside some groups as lanes across them. */
    static lanes<Row extends JsonObject>(
        groups: readonly ObjectGroup<Row>[],
    ): readonly ObjectGroup<Row>[] {
        const inner = groups.flatMap((group) => group.groups);
        const byValue = Map.groupBy(inner, (group) => JSON.stringify(group.value));

        return [...byValue.values()].flatMap((each) => each.slice(0, 1));
    }

    /** The key it is told apart by, its outer group's first. */
    get key(): string {
        const own = JSON.stringify(this.value);

        return this.outer === undefined ? own : `${this.outer.key}/${own}`;
    }

    /** The groups it is in by the view's fields, itself last, none for the group of all. */
    get chain(): readonly ObjectGroup<Row>[] {
        const outer = this.outer?.chain ?? [];

        return this.by === null ? [] : [...outer, this];
    }

    /** List itself and the groups inside it, each before its inner ones. */
    walk(): readonly ObjectGroup<Row>[] {
        return [this, ...this.groups.flatMap((group) => group.walk())];
    }

    /** Find the group inside it with a lane's value, an empty one where it has none. */
    cell(lane: ObjectGroup<Row>): ObjectGroup<Row> {
        const found = this.groups.find((group) => group.value === lane.value);

        return (
            found ??
            new ObjectGroup({
                by: lane.by,
                value: lane.value,
                rows: [],
                object: lane.object,
                outer: this,
            })
        );
    }

    /** Read the row a row moved into it lands after, before the next row or at the end. */
    after(
        this: ObjectGroup<JsonObject & { readonly id: string }>,
        id: string,
        next: string | undefined,
    ): string | null {
        // find the place among the other rows, at the end without a next row
        const others = this.rows.filter((row) => row.id !== id);
        const at = next === undefined ? others.length : others.findIndex((row) => row.id === next);

        // refuse a next row the group does not have
        if (at === -1) {
            throw new TypeError(`row '${next}' is missing: the group has no such row`);
        }

        return at === 0 ? null : (others[at - 1]?.id ?? null);
    }
}

/** One way of looking at a type's objects. */
export const ObjectView = Object.assign(objectView, {
    /** Declare a view in code, its condition open to the reader and the time it runs at. */
    of(view: Omit<ObjectView, "where"> & { readonly where?: OpenCondition }): ObjectView {
        // close the condition over its variables, then refuse an invalid view
        const declared =
            view.where === undefined ? view : { ...view, where: Condition.json(view.where) };

        return objectView.parse(declared);
    },

    /** The view as a saved row stores it: everything but the name, which the row keeps apart. */
    stored: viewShape.omit({ name: true }),

    /** Read the first field a view groups by, refusing a view grouping none. */
    by(view: ObjectView): string {
        return present(view.groupBy?.[0], `the field view '${view.name}' groups by`);
    },

    /** Refuse a view whose board groups its objects by no field. */
    requireGrouped(name: string, view: Omit<ObjectView, "name">): void {
        if (!isBoardGrouped(view)) {
            throw ObjectError.of(
                "VIEW_INVALID",
                `view '${name}' is invalid: a board view must group its objects by a field`,
            );
        }
    },
});

/** The initial a list groups a word under: its first letter without accents, else a sign. */
export const Initial = {
    /** The group of words starting with anything but a letter. */
    other: "#",

    /** Read a word's initial, in capitals. */
    of(word: string): string {
        // fold accents into their letter, as dictionaries file them
        const [first = ""] = word.trim().normalize("NFD");
        const letter = first.toLocaleUpperCase();

        return /^\p{L}$/u.test(letter) ? letter : Initial.other;
    },
};

/** Report whether a view's board, where it draws one, groups its objects by a field. */
function isBoardGrouped(view: {
    readonly layout: ObjectLayout;
    readonly groupBy?: readonly string[] | undefined;
}): boolean {
    return view.layout.kind !== "board" || (view.groupBy ?? []).length > 0;
}
