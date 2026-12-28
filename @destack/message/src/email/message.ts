import { ObjectReference } from "@destack/sync";
import { MailContent } from "@destack/email/letterhead";
import { schema } from "@destack/schema";

/** The person an email goes to, whose account keeps the address. */
export const PersonDestination = schema.object({
    /** The email channel. */
    channel: schema.literal("email"),
    /** The person. */
    user: schema.identifier("user"),
});

/** The object an email goes to, which keeps the address of somebody outside the space. */
export const ObjectDestination = schema.object({
    /** The email channel. */
    channel: schema.literal("email"),
    /** The object. */
    object: ObjectReference,
    /** The object's field with the address, read as the email is sent. */
    field: schema.string().min(1),
});

/** An email's subject and text. */
const EmailText = MailContent.pick({ subject: true, text: true })
    .extend({
        /** The email channel. */
        channel: schema.literal("email"),
    })
    .strict();

/** An email's subject and bodies, which its space's header and footer go around. */
const EmailCard = MailContent.extend({
    /** The email channel. */
    channel: schema.literal("email"),
});

/** What an email says: a text to a person, or a card to somebody outside the space. */
export const EmailContent = schema.union([EmailCard, EmailText]);
/** What an email says. */
export type EmailContent = schema.Infer<typeof EmailContent>;
