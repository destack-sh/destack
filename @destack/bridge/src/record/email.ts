import { schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { defineRecord } from "./record.ts";

/** A person or list on an email. */
const Person = schema.object({
    /** The person, by their account or their email address. */
    subject: Subject,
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
        /** Who receives replies, the author by default. */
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
        /** The text as Markdown, absent for an email written in the space. */
        content: schema.string().exactOptional(),
        /** The HTML as it came, absent for a plain text and an email written in the space. */
        html: schema.string().exactOptional(),
        /** The files at the provider. */
        attachments: schema
            .array(
                schema.object({
                    /** The key in the email. */
                    key: schema.string().min(1),
                    /** The name. */
                    name: schema.string().min(1),
                    /** The media type. */
                    type: schema.string().min(1),
                    /** The size in bytes. */
                    size: schema.number().int().nonnegative(),
                    /** The Content-ID by which the HTML shows it, empty for none. */
                    contentId: schema.string(),
                }),
            )
            .exactOptional(),
        /** The Message-ID of the email it replies to. */
        inReplyTo: schema.string().exactOptional(),
        /** The Message-IDs of the earlier emails in the conversation, oldest first. */
        references: schema.array(schema.string()).exactOptional(),
        /** Whether it came or went. */
        state: schema.enum(["received", "sent"]),
        /** When it came or went, in UTC epoch milliseconds. */
        at: schema.number().int(),
        /** Whether somebody read it in the mailbox. */
        isRead: schema.boolean(),
    }),
});
