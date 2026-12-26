import { schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { defineRecord } from "./record.ts";

/** A person or list on an email. */
const Person = schema.object({
    /** The person, by their account or their email address. */
    person: Subject,
    /** The name as the email writes it, empty for none. */
    name: schema.string(),
});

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
});

/** An email of a thread, after JMAP (RFC 8621). */
export const EmailRecord = defineRecord({
    name: "email",
    values: schema.object({
        /** The Message-ID, the same in every mailbox, empty for none. */
        messageId: schema.string(),
        /** Who wrote it. */
        from: Person,
        /** Who it is to. */
        to: schema.array(Person),
        /** Who gets a copy. */
        cc: schema.array(Person),
        /** Who gets a copy unseen by the others. */
        bcc: schema.array(Person),
        /** The subject, empty for none. */
        subject: schema.string(),
        /** The first line or two. */
        preview: schema.string(),
        /** The plain text, empty for none. */
        text: schema.string(),
        /** Whether it came or went. */
        state: schema.enum(["received", "sent"]),
        /** When it came or went, in UTC epoch milliseconds. */
        at: schema.number().int(),
        /** Whether somebody read it in the mailbox. */
        isRead: schema.boolean(),
    }),
});
