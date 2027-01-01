import { type Message, t } from "@destack/locale";
import { present, schema, type TimeScale, type TimeZone } from "@destack/schema";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import type { Timed } from "../trait/timed.ts";
import { ObjectBoardDisplay } from "./board.ts";
import { ObjectListDisplay } from "./list.ts";
import { ObjectCalendarDisplay } from "./calendar.ts";
import { ObjectChartDisplay } from "./chart.ts";
import { ObjectFeedDisplay } from "./feed.ts";
import { ObjectGalleryDisplay } from "./gallery.ts";
import { ObjectTableDisplay } from "./table.ts";
import { ObjectTimelineDisplay } from "./timeline.ts";

/** The fields and times of an object type. */
export interface ObjectDisplaySource {
    /** The fields, by property. */
    readonly fields: Readonly<Record<string, Field>>;
    /** Whether the type presents a cover or each object's icon, which a gallery card shows. */
    readonly hasCard: boolean;
    /** Whether the type declares a board. */
    readonly hasBoard: boolean;
    /** Whether the type stores events, which a feed shows. */
    readonly isEvents: boolean;
    /** The times of the type's objects, absent for a type that is not timed. */
    readonly timed: Timed | undefined;
}

/** How a list of objects draws, such as a table, a board or a chart. */
const kinds = schema.discriminatedUnion("kind", [
    ObjectTableDisplay,
    ObjectListDisplay,
    ObjectBoardDisplay,
    ObjectCalendarDisplay,
    ObjectTimelineDisplay,
    ObjectGalleryDisplay,
    ObjectFeedDisplay,
    ObjectChartDisplay,
]);
/** How a list of objects draws. */
export type ObjectDisplay = schema.Infer<typeof kinds>;

/** How each display kind reads, such as in a layout's options. */
const TITLES: Readonly<Record<ObjectDisplay["kind"], Message>> = {
    table: t.context("option")`Table`,
    list: t.context("option")`List`,
    board: t.context("option")`Board`,
    calendar: t.context("option")`Calendar`,
    timeline: t.context("option")`Timeline`,
    gallery: t.context("option")`Gallery`,
    feed: t.context("option")`Feed`,
    chart: t.context("option")`Chart`,
};

/** How a list of objects draws, such as a table, a board or a chart. */
export const ObjectDisplay = Object.assign(kinds, {
    /** How each display kind reads. */
    titles: TITLES,

    /** List the displays of a type. */
    list(source: ObjectDisplaySource): ObjectDisplay[] {
        // derive each display of the type
        const fields = Object.entries(source.fields);

        return [
            { kind: "table" },
            { kind: "list" },
            ...(source.hasBoard || fields.some(([, field]) => field.isOrdered)
                ? [{ kind: "board" as const }]
                : []),
            ...fields
                .filter(
                    ([property, field]) =>
                        field.type === "time" ||
                        field.type === "date" ||
                        source.timed?.property === property,
                )
                .map(([property]) => ({ kind: "calendar" as const, by: property })),
            ...(source.timed !== undefined ? [{ kind: "timeline" as const }] : []),
            ...(source.hasCard ? [{ kind: "gallery" as const }] : []),
            ...(source.isEvents ? [{ kind: "feed" as const }] : []),
            { kind: "chart", form: "bar" },
        ];
    },

    /** Whether a display places objects by their times, apart from groups, trees and fields. */
    isTimed(display: ObjectDisplay): boolean {
        return display.kind === "calendar" || display.kind === "timeline";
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
            return ObjectCalendarDisplay.query(display, query, type, timeZone, window);
        } else if (display.kind === "timeline") {
            return present(type.timed, `the times of ${type.name}`).query(query, timeZone, window);
        } else if (display.kind === "feed") {
            return ObjectFeedDisplay.query(query);
        }

        return query;
    },
});
