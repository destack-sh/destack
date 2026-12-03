import { present, schema, type TimeScale, type TimeZone } from "@destack/schema";
import type { Field } from "../field/field.ts";
import { ObjectBoardLayout } from "./board.ts";
import { ObjectListLayout } from "./list.ts";
import { ObjectCalendarLayout } from "./calendar.ts";
import { ObjectFeedLayout } from "./feed.ts";
import { ObjectGalleryLayout } from "./gallery.ts";
import { ObjectTableLayout } from "./table.ts";
import { ObjectTimelineLayout } from "./timeline.ts";

import { ObjectTreeLayout } from "./tree.ts";

/** The fields, tree and declared layouts of an object type. */
export interface ObjectLayoutSource {
    /** The fields, by property. */
    readonly fields: Readonly<Record<string, Field>>;
    /** Whether the type nests under objects of its own type through its parent field. */
    readonly isTree: boolean;
    /** Whether the type presents a cover, which a gallery shows. */
    readonly hasCover: boolean;
    /** Whether the type stores events, which a feed shows. */
    readonly isEvents: boolean;
    /** The layouts the type declares beside the derived ones. */
    readonly declared: readonly ObjectLayout[];
}

/** How a set of objects draws: a table, list, tree, board, calendar, timeline, gallery or feed. */
const kinds = schema.discriminatedUnion("kind", [
    ObjectTableLayout,
    ObjectListLayout,
    ObjectTreeLayout,
    ObjectBoardLayout,
    ObjectCalendarLayout,
    ObjectTimelineLayout,
    ObjectGalleryLayout,
    ObjectFeedLayout,
]);
/** How a list of objects draws. */
export type ObjectLayout = schema.Infer<typeof kinds>;

/** How a list of objects draws: a table, tree, board, calendar, timeline, gallery or feed. */
export const ObjectLayout = Object.assign(kinds, {
    /** List the layouts of a type. */
    list(source: ObjectLayoutSource): ObjectLayout[] {
        // derive a tree, a board by a grouping field, a calendar per time field and a feed of events
        const fields = Object.entries(source.fields);
        const derived: ObjectLayout[] = [
            { kind: "table" },
            { kind: "list" },
            ...(source.isTree ? [{ kind: "tree" as const, id: "id", parent: "parent" }] : []),
            ...(fields.some(([, field]) => field.isGrouping) ? [{ kind: "board" as const }] : []),
            ...fields
                .filter(([, field]) => field.type === "time" || field.type === "date")
                .map(([property]) => ({ kind: "calendar" as const, by: property })),
            ...(source.hasCover ? [{ kind: "gallery" as const }] : []),
            ...(source.isEvents ? [{ kind: "feed" as const }] : []),
        ];

        // add each declared layout a derived one leaves out
        const keys = new Set(derived.map((layout) => JSON.stringify(layout)));

        return [
            ...derived,
            ...source.declared.filter((layout) => !keys.has(JSON.stringify(layout))),
        ];
    },

    /** Extend a list query to read what a layout shows, by its kind and its type's fields. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        layout: ObjectLayout,
        query: Query,
        fields: Readonly<Record<string, Field>>,
        timeZone: TimeZone,
        window?: TimeScale,
    ): Query {
        // extend it by the kinds that window their objects
        if (layout.kind === "calendar") {
            const by = present(fields[layout.by], "the calendar's field");

            return ObjectCalendarLayout.query(layout, query, by, timeZone, window);
        } else if (layout.kind === "timeline") {
            return ObjectTimelineLayout.query(layout, query, window);
        } else if (layout.kind === "feed") {
            return ObjectFeedLayout.query(query);
        }

        return query;
    },
});
