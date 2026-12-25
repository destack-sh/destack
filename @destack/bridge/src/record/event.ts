import { PlainDate, Repeat, schema, TimeZone, Url } from "@destack/schema";
import { defineRecord, RecordKey } from "./record.ts";

/** The time of an event. */
const When = schema.discriminatedUnion("kind", [
    schema.object({
        /** Whole days. */
        kind: schema.literal("days"),
        /** The first day. */
        startsOn: PlainDate,
        /** The last day. */
        endsOn: PlainDate,
    }),
    schema.object({
        /** A time range. */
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

/** An event, after JSCalendar (RFC 8984). */
export const EventRecord = defineRecord({
    name: "event",
    values: schema.object({
        /** The identifier, the same in every calendar. */
        uid: schema.string().min(1),
        /** The title, empty for none. */
        title: schema.string(),
        /** The notes, as Markdown. */
        description: schema.string(),
        /** The time, or the first time of a series. */
        when: When,
        /** The repetition, null for a single event. */
        repeat: Repeat.nullable(),
        /** The replaced date of a series, null for none. */
        replaces: schema
            .object({
                /** The series. */
                series: RecordKey,
                /** The date. */
                date: PlainDate,
            })
            .nullable(),
        /** The status. */
        status: schema.enum(["confirmed", "tentative", "canceled"]),
        /** Whether the event blocks the time. */
        isBusy: schema.boolean(),
        /** The visibility. */
        visibility: schema.enum(["calendar", "public", "private"]),
        /** The places. */
        places: schema.array(
            schema.object({
                /** The name or address. */
                name: schema.string().min(1),
                /** The position in degrees. */
                position: schema
                    .object({ latitude: schema.number(), longitude: schema.number() })
                    .exactOptional(),
            }),
        ),
        /** The video or phone calls. */
        meetings: schema.array(
            schema.object({
                /** The URL of the call. */
                url: Url,
            }),
        ),
    }),
});
