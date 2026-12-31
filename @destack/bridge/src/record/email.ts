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

/** An email of a thread, after JMAP (RFC 8621). */
export const EmailRecord = defineRecord({
    name: "email",
    values: schema.object({
        /** The Message-ID, the same in every mailbox, empty for none. */
        messageId: schema.string(),
        /** Who wrote it. */
        from: Person,
        /** Who gets the replies, absent for the person who wrote it. */
        replyTo: schema.array(Person).exactOptional(),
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
        /** The Markdown that a person wrote here, absent for an email from the provider. */
        body: schema.string().exactOptional(),
        /** The Message-ID of the email that it answers, absent for none. */
        inReplyTo: schema.string().exactOptional(),
        /** The Message-IDs of the emails before it, the oldest first, absent for none. */
        references: schema.array(schema.string()).exactOptional(),
        /** Whether it came or went. */
        state: schema.enum(["received", "sent"]),
        /** When it came or went, in UTC epoch milliseconds. */
        at: schema.number().int(),
        /** Whether somebody read it in the mailbox. */
        isRead: schema.boolean(),
    }),
});
