import { LocaleTag } from "@destack/locale";
import { schema, TimeZone } from "@destack/schema";
import { Subject } from "@destack/sync";
import { RecordFile } from "./file.ts";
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
        /** The text as Markdown. */
        content: schema.string().exactOptional(),
        /** The HTML, absent for a plain text. */
        html: schema.string().exactOptional(),
        /** The files at the provider. */
        attachments: schema.array(RecordFile).exactOptional(),
        /** Whether it has files besides those that the HTML shows, derived from the files. */
        hasFiles: schema.boolean().exactOptional(),
        /** The Message-ID of the email it replies to. */
        inReplyTo: schema.string().exactOptional(),
        /** The Message-IDs of the earlier emails in the conversation, oldest first. */
        references: schema.array(schema.string()).exactOptional(),
        /** Whether it came or went. */
        state: schema.enum(["received", "sent"]),
        /** When it came or went, in UTC epoch milliseconds. */
        at: schema.number().int(),
        /** The time zone of the sender, absent for a received email. */
        timeZone: TimeZone.exactOptional(),
        /** The language and region of the sender, absent for a received email. */
        locale: LocaleTag.exactOptional(),
        /** Whether somebody read it in the mailbox. */
        isRead: schema.boolean(),
    }),
    derive: ({ attachments = [] }) => ({
        hasFiles: attachments.some(({ contentId }) => contentId === undefined),
    }),
});
