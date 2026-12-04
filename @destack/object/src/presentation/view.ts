import { IconName } from "@destack/icon/name";
import { Condition, OrderBy } from "@destack/db";
import { Message } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectLayout } from "../layout/layout.ts";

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
    /** The field grouping the objects, none for one group of every object. */
    groupBy: schema.string().min(1).exactOptional(),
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
});
/** How a person arranges a view. */
export type ObjectViewArrangement = schema.Infer<typeof arrangementShape>;

/** How a person arranges a view, in place of the view's own grouping, order, layout and folds. */
export const ObjectViewArrangement = Object.assign(arrangementShape, {
    /** Read a view's own arrangement. */
    of(view: ObjectView): ObjectViewArrangement {
        const { orderBy, groupBy, hasEmptyGroups, hasNested, layout, fields, collapsed } = view;

        return arrangementShape.parse(
            schema.defined({
                orderBy,
                groupBy,
                hasEmptyGroups,
                hasNested,
                layout,
                fields,
                collapsed,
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

/** One group of a view's objects: a value of its grouping field, and the objects with it. */
export interface ObjectGroup<Row extends JsonObject = ObjectRow> {
    /** The value, null for the objects without one of the listed values. */
    readonly value: string | number | null;
    /** The objects with the value. */
    readonly rows: readonly Row[];
    /** The object the value refers to, for a group by a reference, else none. */
    readonly object: JsonObject | undefined;
}

/** One group of a view's objects: a value of its grouping field, and the objects with it. */
export const ObjectGroup = {
    /** Read the key a group is told apart by, such as a collapsed group's in a setting. */
    key(group: ObjectGroup): string {
        return JSON.stringify(group.value);
    },

    /** Read the row a row moved into a group lands after, before the next row or at the end. */
    after(
        group: ObjectGroup<JsonObject & { readonly id: string }>,
        id: string,
        next: string | undefined,
    ): string | null {
        // find the place among the other rows, at the end without a next row
        const others = group.rows.filter((row) => row.id !== id);
        const at = next === undefined ? others.length : others.findIndex((row) => row.id === next);

        // refuse a next row the group does not have
        if (at === -1) {
            throw new TypeError(`row '${next}' is missing: the group has no such row`);
        }

        return at === 0 ? null : (others[at - 1]?.id ?? null);
    },
};

/** One way of looking at a type's objects. */
export const ObjectView = Object.assign(objectView, {
    /** The view as a saved row stores it: everything but the name, which the row keeps apart. */
    stored: viewShape.omit({ name: true }),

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

/** Report whether a view's board, where it draws one, groups its objects by a field. */
function isBoardGrouped(view: {
    readonly layout: ObjectLayout;
    readonly groupBy?: string | undefined;
}): boolean {
    return view.layout.kind !== "board" || view.groupBy !== undefined;
}
