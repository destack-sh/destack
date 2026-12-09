import { type Message, t } from "@destack/locale";
import { present, schema, type TimeScale, type TimeZone } from "@destack/schema";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectBoardLayout } from "./board.ts";
import { ObjectListLayout } from "./list.ts";
import { ObjectCalendarLayout } from "./calendar.ts";
import { ObjectFeedLayout } from "./feed.ts";
import { ObjectGalleryLayout } from "./gallery.ts";
import { ObjectTableLayout } from "./table.ts";
import { ObjectTimelineLayout } from "./timeline.ts";

import { ObjectTreeLayout } from "./tree.ts";

/** The fields, tree and times of an object type. */
export interface ObjectLayoutSource {
    /** The fields, by property. */
    readonly fields: Readonly<Record<string, Field>>;
    /** How the objects nest under each other, absent for objects that do not. */
    readonly tree: ObjectTreeLayout | undefined;
    /** Whether the type presents a cover, which a gallery shows. */
    readonly hasCover: boolean;
    /** Whether the type stores events, which a feed shows. */
    readonly isEvents: boolean;
    /** Whether the objects have a start and an end, which a timeline shows. */
    readonly isTimed: boolean;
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

/** How each layout kind reads, such as in a view switcher. */
const TITLES: Readonly<Record<ObjectLayout["kind"], Message>> = {
    table: t.context("option")`Table`,
    list: t.context("option")`List`,
    tree: t.context("option")`Tree`,
    board: t.context("option")`Board`,
    calendar: t.context("option")`Calendar`,
    timeline: t.context("option")`Timeline`,
    gallery: t.context("option")`Gallery`,
    feed: t.context("option")`Feed`,
};

/** How a list of objects draws: a table, tree, board, calendar, timeline, gallery or feed. */
export const ObjectLayout = Object.assign(kinds, {
    /** How each layout kind reads. */
    titles: TITLES,

    /** List the layouts of a type. */
    list(source: ObjectLayoutSource): ObjectLayout[] {
        // derive a tree, a board by a grouping field, a calendar per time field, a timeline and a feed
        const fields = Object.entries(source.fields);

        return [
            { kind: "table" },
            { kind: "list" },
            ...(source.tree === undefined ? [] : [source.tree]),
            ...(fields.some(([, field]) => field.isGrouping) ? [{ kind: "board" as const }] : []),
            ...fields
                .filter(([, field]) => field.type === "time" || field.type === "date")
                .map(([property]) => ({ kind: "calendar" as const, by: property })),
            ...(source.isTimed ? [{ kind: "timeline" as const }] : []),
            ...(source.hasCover ? [{ kind: "gallery" as const }] : []),
            ...(source.isEvents ? [{ kind: "feed" as const }] : []),
        ];
    },

    /** Extend a list query to read what a layout shows, by its kind and its type. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        layout: ObjectLayout,
        query: Query,
        type: ObjectType,
        timeZone: TimeZone,
        window?: TimeScale,
    ): Query {
        // extend it by the kinds that window their objects
        if (layout.kind === "calendar") {
            const by = present(type.fields[layout.by], "the calendar's field");

            return ObjectCalendarLayout.query(layout, query, by, timeZone, window);
        } else if (layout.kind === "timeline") {
            return present(type.timed, `the times of ${type.name}`).query(query, window);
        } else if (layout.kind === "feed") {
            return ObjectFeedLayout.query(query);
        }

        return query;
    },
});
