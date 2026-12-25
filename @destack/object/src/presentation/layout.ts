import { IconName } from "@destack/icon";
import { Condition, type OpenCondition, OrderBy } from "@destack/db";
import { Measure } from "@destack/sync";
import { Message, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { canonicalize, type JsonObject, present, schema } from "@destack/schema";
import { ObjectDisplay } from "../display/display.ts";
import type { ChoiceValue } from "../field/choice.ts";

/** Which finished objects a layout shows: all, those of the past day, week or month, or none. */
export const ObjectCompleted = schema.enum(["all", "day", "week", "month", "none"]);
/** Which objects in a final state a layout shows. */
export type ObjectCompleted = schema.Infer<typeof ObjectCompleted>;

/** How a layout shows the children of objects: none, all in a flat list, or as a tree. */
export const ObjectChildren = schema.enum(["none", "flat", "tree"]);
/** How a layout shows the children of objects. */
export type ObjectChildren = schema.Infer<typeof ObjectChildren>;

/** A layout's name: lowercase words joined by hyphens, as deep links and flags write it. */
export const LayoutName = schema.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/** The keys of some groups of a layout's objects. */
export const ObjectGroupKeys = schema.array(schema.string()).readonly();

/** One way of looking at a type's objects: a filter, an order, groups, a display and fields. */
const layoutShape = schema.object({
    /** The layout's name, such as `board-by-state`, which flags and deep links pick it by. */
    name: LayoutName,
    /** The layout's title as people read it, such as Board by state, or a person's own. */
    title: Message.or(schema.string().min(1)),
    /** The icon beside the layout's title, such as in a layout switcher. */
    icon: IconName.exactOptional(),
    /** One sentence on what the layout shows. */
    description: Message.exactOptional(),
    /** The condition the objects shown meet, every object when absent. */
    where: Condition.schema.exactOptional(),
    /** How the objects sort within their groups. */
    orderBy: OrderBy.schema.exactOptional(),
    /** The fields grouping the objects, outer first, such as status then assignee. */
    groupBy: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** Whether the groups without objects show, the display's default when absent. */
    hasEmptyGroups: schema.boolean().exactOptional(),
    /** How the children of objects show, none when absent. */
    children: ObjectChildren.exactOptional(),
    /** How the objects draw, such as a table or a board. */
    display: ObjectDisplay,
    /** The fields shown beside the title, the display's default when absent. */
    fields: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** The groups folded to their headings, by their keys. */
    collapsed: ObjectGroupKeys.exactOptional(),
    /** The totals of each group and of the layout, by name, such as the sum of the estimates. */
    totals: schema.record(schema.string().min(1), Measure).exactOptional(),
    /** The fields whose values count the objects beside them, each value picking a filter. */
    facets: schema.array(schema.string().min(1)).readonly().exactOptional(),
    /** Which objects in a final state show, all of them when absent. */
    completed: ObjectCompleted.exactOptional(),
    /** Whether a person's start page lists the objects. */
    isStart: schema.literal(true).exactOptional(),
});

/** One way of looking at a type's objects, a board grouping them by a field. */
const layoutSchema = layoutShape.refine(isBoardGrouped, {
    message: "a board layout groups its objects by a field",
});
/** One way of looking at a type's objects. */
export type Layout = schema.Infer<typeof layoutSchema>;

/** How a person arranges a layout: how it groups, orders, draws and folds, in place of its own. */
const arrangementShape = layoutShape.pick({
    orderBy: true,
    groupBy: true,
    hasEmptyGroups: true,
    children: true,
    display: true,
    fields: true,
    collapsed: true,
    totals: true,
    facets: true,
    completed: true,
});
/** How a person arranges a layout. */
export type LayoutArrangement = schema.Infer<typeof arrangementShape>;

/** How a person arranges a layout, in place of its own grouping, order, display and folds. */
export const LayoutArrangement = Object.assign(arrangementShape, {
    /** Read a layout's own arrangement. */
    of(layout: Layout): LayoutArrangement {
        const {
            orderBy,
            groupBy,
            hasEmptyGroups,
            children,
            display,
            fields,
            collapsed,
            totals,
            facets,
            completed,
        } = layout;

        return arrangementShape.parse(
            schema.defined({
                orderBy,
                groupBy,
                hasEmptyGroups,
                children,
                display,
                fields,
                collapsed,
                totals,
                facets,
                completed,
            }),
        );
    },

    /** Arrange a layout as a person did, replacing all of its own arrangement. */
    apply(layout: Layout, arrangement: LayoutArrangement): Layout {
        const { name, title, icon, description, where } = layout;

        return layoutSchema.parse(
            schema.defined({ name, title, icon, description, where, ...arrangement }),
        );
    },
});

/** An object's row: its fields, with its identifier and scope. */
export type ObjectRow = JsonObject & { readonly id: string; readonly scope: string };

/** Read rows of any object type. */
export const ObjectRow = {
    /** Read a stored row's id and scope, which every stored object has. */
    of(row: JsonObject): ObjectRow {
        return {
            ...row,
            id: schema.string().parse(row["id"]),
            scope: schema.string().parse(row["scope"]),
        };
    },
};

/** The values a layout's field groups by in order, or the objects they refer to, or none. */
export type ObjectGroupListing = readonly ChoiceValue[] | readonly JsonObject[] | undefined;

/** One group of a layout's objects: a value of a field, its objects, and the groups inside it. */
export class ObjectGroup<Row extends JsonObject = ObjectRow> {
    /** The field it groups by, null for the one group of a layout grouping none. */
    readonly by: string | null;
    /** The value, null for the objects without one of the listed values. */
    readonly value: ChoiceValue | null;
    /** The objects with the value. */
    readonly rows: readonly Row[];
    /** The object the value refers to, for a group by a reference, else none. */
    readonly object: JsonObject | undefined;
    /** The group it is in, none for a group of the layout's first field. */
    readonly outer: ObjectGroup<Row> | undefined;
    /** The groups of its objects by the layout's next field, none without one. */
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

    /** Create the one group of a layout grouping none. */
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

    /** The groups it is in by the layout's fields, itself last, none for the group of all. */
    get chain(): readonly ObjectGroup<Row>[] {
        const outer = this.outer?.chain ?? [];

        return this.by === null ? [] : [...outer, this];
    }

    /** List itself and the groups inside it, each before its inner ones. */
    walk(): readonly ObjectGroup<Row>[] {
        return [this, ...this.groups.flatMap((group) => group.walk())];
    }

    /** List the innermost groups inside it, itself where it has none inside. */
    leaves(): readonly ObjectGroup<Row>[] {
        return this.walk().filter((group) => group.groups.length === 0);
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
}

/** A layout as a space saves it: its name and title beside the rest. */
export interface SavedLayout extends Pick<Layout, "name" | "title"> {
    /** What the layout shows and how. */
    readonly layout: Omit<Layout, "name" | "title">;
}

/** One way of looking at a type's objects. */
export const Layout = Object.assign(layoutSchema, {
    /** Declare a layout in code, its condition open to the reader and the time it runs at. */
    of(layout: Omit<Layout, "where"> & { readonly where?: OpenCondition }): Layout {
        // close the condition over its variables, then refuse an invalid layout
        const declared =
            layout.where === undefined
                ? layout
                : { ...layout, where: Condition.json(layout.where) };

        return layoutSchema.parse(declared);
    },

    /** The objects as a tree. */
    tree: layoutSchema.parse({
        name: "tree",
        title: t.context("title")`Tree`,
        icon: "list-tree",
        children: "tree",
        display: { kind: "list" },
    }),

    /** The layout as a saved row stores it: everything but the name and title, its own columns. */
    stored: layoutShape.omit({ name: true, title: true }),

    /** List a type's layouts under those a space saved, each saved one in place of its name's. */
    under(declared: readonly Layout[], saved: readonly SavedLayout[]): Layout[] {
        // read each saved row as a layout
        const stored = saved.map(({ name, title, layout }): Layout => ({ name, title, ...layout }));
        const names = new Set(declared.map((each) => each.name));

        return [
            ...declared.map((each) => stored.find((row) => row.name === each.name) ?? each),
            ...stored.filter((row) => !names.has(row.name)),
        ];
    },

    /** Reuse each earlier layout that is the same, and the earlier list when all are. */
    reuse(earlier: readonly Layout[], layouts: readonly Layout[]): readonly Layout[] {
        // take an earlier layout for each that is the same
        const next = layouts.map(
            (layout) =>
                earlier.find((each) => canonicalize(each) === canonicalize(layout)) ?? layout,
        );
        const isEarlier =
            next.length === earlier.length &&
            next.every((layout, index) => layout === earlier[index]);

        return isEarlier ? earlier : next;
    },

    /** Read the first field a layout groups by, refusing a layout grouping none. */
    by(layout: Layout): string {
        return present(layout.groupBy?.[0], `the field layout '${layout.name}' groups by`);
    },

    /** Report whether a layout shows empty groups at a level. */
    showsEmptyGroups(layout: Layout, level = 0): boolean {
        return layout.hasEmptyGroups ?? (layout.display.kind === "board" && level === 0);
    },

    /** Refuse a layout whose board groups its objects by no field. */
    requireGrouped(name: string, layout: Omit<Layout, "name" | "title">): void {
        if (!isBoardGrouped(layout)) {
            throw ObjectError.of(
                "LAYOUT_INVALID",
                `layout '${name}' is invalid: a board layout must group its objects by a field`,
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

        // use the first of two capitals, such as S for ß
        const [letter = ""] = first.toLocaleUpperCase();

        return /^\p{L}$/u.test(letter) ? letter : Initial.other;
    },

    /** Compare two initials by code point, with the sign last. */
    compare(left: string, right: string): number {
        const isOther = Number(left === Initial.other) - Number(right === Initial.other);

        return isOther === 0 ? Number(left > right) - Number(left < right) : isOther;
    },
};

/** Report whether a layout's board, where it draws one, groups its objects by a field. */
function isBoardGrouped(layout: {
    readonly display: ObjectDisplay;
    readonly groupBy?: readonly string[] | undefined;
}): boolean {
    return layout.display.kind !== "board" || (layout.groupBy ?? []).length > 0;
}
