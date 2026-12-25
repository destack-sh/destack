import { schema, TimeZone } from "@destack/schema";
import { defineRecord } from "./record.ts";

/** A calendar. */
export const CalendarRecord = defineRecord({
    name: "calendar",
    values: schema.object({
        /** The name. */
        name: schema.string().exactOptional(),
        /** The description. */
        description: schema.string().exactOptional(),
        /** The time zone. */
        timeZone: TimeZone.exactOptional(),
    }),
});
