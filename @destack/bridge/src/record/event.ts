import { PlainDate, Repeat, schema, TimeZone, Url } from "@destack/schema";
import { defineRecord, RecordKey } from "./record.ts";

/** When an event happens: over whole days, or from an instant to another. */
const When = schema.discriminatedUnion("kind", [
    schema.object({
        /** Over whole days. */
        kind: schema.literal("days"),
        /** The first day. */
        startsOn: PlainDate,
        /** The last day, the first one for a single day. */
        endsOn: PlainDate,
    }),
    schema.object({
        /** From an instant to another. */
        kind: schema.literal("timed"),
        /** The start, in UTC epoch milliseconds. */
        startsAt: schema.number().int(),
        /** The end, in UTC epoch milliseconds. */
        endsAt: schema.number().int(),
        /** The time zone of the start. */
        startZone: TimeZone,
        /** The time zone of the end. */
        endZone: TimeZone,
    }),
]);

/** An event of a calendar at a provider, after JSCalendar (RFC 8984). */
export const EventRecord = defineRecord({
    name: "event",
    values: schema.object({
        /** The identifier in every calendar that has the event. */
        uid: schema.string().min(1),
        /** The title, empty without one. */
        title: schema.string(),
        /** The notes, as Markdown. */
        description: schema.string(),
        /** When the event happens, a series for the first time. */
        when: When,
        /** When the event repeats, null for a single one. */
        repeat: Repeat.nullable(),
        /** The date of a series that the event replaces, null for none. */
        replaces: schema
            .object({
                /** The series. */
                series: RecordKey,
                /** The date. */
                date: PlainDate,
            })
            .nullable(),
        /** Whether the event takes place. */
        status: schema.enum(["confirmed", "tentative", "canceled"]),
        /** Whether the event takes up time. */
        isBusy: schema.boolean(),
        /** Who sees more than the time. */
        visibility: schema.enum(["calendar", "public", "private"]),
        /** Where the event happens. */
        places: schema.array(
            schema.object({
                /** The name or address people read. */
                name: schema.string().min(1),
                /** The position on the map, in degrees. */
                position: schema
                    .object({ latitude: schema.number(), longitude: schema.number() })
                    .exactOptional(),
            }),
        ),
        /** The calls people join by. */
        meetings: schema.array(
            schema.object({
                /** The address that joins the call. */
                url: Url,
            }),
        ),
    }),
});
