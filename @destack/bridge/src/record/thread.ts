import { schema } from "@destack/schema";
import { defineRecord } from "./record.ts";

/** A conversation in a mailbox. */
export const ThreadRecord = defineRecord({
    name: "thread",
    values: schema.object({
        /** The subject of its first email, empty for none. */
        subject: schema.string(),
        /** Where it is. */
        place: schema.enum(["inbox", "archive", "spam"]),
        /** When its newest email came or went, in UTC epoch milliseconds. */
        activeAt: schema.number().int(),
    }),
    createdAt: ({ activeAt }) => activeAt,
});
