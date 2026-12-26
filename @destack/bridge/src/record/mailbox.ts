import { schema } from "@destack/schema";
import { defineRecord } from "./record.ts";

/** A mailbox. */
export const MailboxRecord = defineRecord({
    name: "mailbox",
    values: schema.object({
        /** The address that people write to. */
        address: schema.email(),
        /** The start of its emails in UTC epoch milliseconds, absent for all. */
        since: schema.number().int().exactOptional(),
    }),
});
