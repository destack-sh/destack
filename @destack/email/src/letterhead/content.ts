import { LocaleTag } from "@destack/locale";
import { schema } from "@destack/schema";
import { BODY_LENGTH, SUBJECT_LENGTH } from "../transport/mail.ts";

/** What an email says, without the header and the footer of its sender. */
export const MailContent = schema.object({
    /** The subject. */
    subject: schema.string().min(1).max(SUBJECT_LENGTH),
    /** The line a list of emails shows after the subject. */
    preview: schema.string().max(SUBJECT_LENGTH).exactOptional(),
    /** The rows of the card, which `MailMarkup.require` takes. */
    html: schema.string().max(BODY_LENGTH),
    /** The text of the same parts. */
    text: schema.string().max(BODY_LENGTH),
    /** The language it is written in. */
    locale: LocaleTag,
});
/** What an email says, without the header and the footer of its sender. */
export type MailContent = schema.Infer<typeof MailContent>;
