import { schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { defineRecord } from "./record.ts";

/** A person invited to an event, after the participants of JSCalendar (RFC 8984). */
export const AttendeeRecord = defineRecord({
    name: "attendee",
    values: schema.object({
        /** Who is invited. */
        who: schema.object({
            /** A person. */
            kind: schema.literal("person"),
            /** The person, by their account or their email address. */
            person: Subject,
            /** The name as the invitation writes it, empty for none. */
            name: schema.string(),
        }),
        /** What the person is to the event. */
        role: schema.enum(["organizer", "required", "optional"]),
        /** The answer to the invitation. */
        response: schema.enum(["waiting", "accepted", "tentative", "declined"]),
        /** The note with the answer, empty for none. */
        note: schema.string(),
        /** How many more people the person brings. */
        companions: schema.number().int().min(0),
    }),
});
