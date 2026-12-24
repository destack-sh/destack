import { schema, TimeZone } from "@destack/schema";
import { defineRecord } from "./record.ts";

/** A calendar at a provider. */
export const CalendarRecord = defineRecord({
    name: "calendar",
    values: schema.object({
        /** The name. */
        name: schema.string().exactOptional(),
        /** What the calendar is for. */
        description: schema.string().exactOptional(),
        /** The time zone of its events. */
        timeZone: TimeZone.exactOptional(),
    }),
});
