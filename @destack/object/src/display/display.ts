import { type Message, t } from "@destack/locale";
import { present, schema, type TimeScale, type TimeZone } from "@destack/schema";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectBoardDisplay } from "./board.ts";
import { ObjectListDisplay } from "./list.ts";
import { ObjectCalendarDisplay } from "./calendar.ts";
import { ObjectFeedDisplay } from "./feed.ts";
import { ObjectGalleryDisplay } from "./gallery.ts";
import { ObjectTableDisplay } from "./table.ts";
import { ObjectTimelineDisplay } from "./timeline.ts";

import { ObjectTreeDisplay } from "./tree.ts";

/** The fields, tree and times of an object type. */
export interface ObjectDisplaySource {
    /** The fields, by property. */
    readonly fields: Readonly<Record<string, Field>>;
    /** How the objects nest under each other, absent for objects that do not. */
    readonly tree: ObjectTreeDisplay | undefined;
    /** Whether the type presents a cover or each object's icon, which a gallery card shows. */
    readonly hasCard: boolean;
    /** Whether the type stores events, which a feed shows. */
    readonly isEvents: boolean;
    /** Whether the objects have a start and an end, which a timeline shows. */
    readonly isTimed: boolean;
}

/** How a list of objects draws: a table, list, tree, board, calendar, timeline, gallery or feed. */
const kinds = schema.discriminatedUnion("kind", [
    ObjectTableDisplay,
    ObjectListDisplay,
    ObjectTreeDisplay,
    ObjectBoardDisplay,
    ObjectCalendarDisplay,
    ObjectTimelineDisplay,
    ObjectGalleryDisplay,
    ObjectFeedDisplay,
]);
/** How a list of objects draws. */
export type ObjectDisplay = schema.Infer<typeof kinds>;

/** How each display kind reads, such as in a layout's options. */
const TITLES: Readonly<Record<ObjectDisplay["kind"], Message>> = {
    table: t.context("option")`Table`,
    list: t.context("option")`List`,
    tree: t.context("option")`Tree`,
    board: t.context("option")`Board`,
    calendar: t.context("option")`Calendar`,
    timeline: t.context("option")`Timeline`,
    gallery: t.context("option")`Gallery`,
    feed: t.context("option")`Feed`,
};

/** How a list of objects draws: a table, list, tree, board, calendar, timeline, gallery or feed. */
export const ObjectDisplay = Object.assign(kinds, {
    /** How each display kind reads. */
    titles: TITLES,

    /** List the displays of a type. */
    list(source: ObjectDisplaySource): ObjectDisplay[] {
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
            ...(source.hasCard ? [{ kind: "gallery" as const }] : []),
            ...(source.isEvents ? [{ kind: "feed" as const }] : []),
        ];
    },

    /** Extend a list query to read what a display shows, by its kind and its type. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        display: ObjectDisplay,
        query: Query,
        type: ObjectType,
        timeZone: TimeZone,
        window?: TimeScale,
    ): Query {
        // extend it by the kinds that window their objects
        if (display.kind === "calendar") {
            const by = present(type.fields[display.by], "the calendar's field");

            return ObjectCalendarDisplay.query(display, query, by, timeZone, window);
        } else if (display.kind === "timeline") {
            return present(type.timed, `the times of ${type.name}`).query(query, window);
        } else if (display.kind === "feed") {
            return ObjectFeedDisplay.query(query);
        }

        return query;
    },
});
