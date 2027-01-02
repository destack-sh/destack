import { MailError, type SesFailure, type SmtpReply } from "@destack/email/error";
import { Letterhead } from "@destack/email/letterhead";
import type { Mail, MailTransport } from "@destack/email/transport";
import type { EmailContent } from "./message.ts";
import { type Delivery, type MessageProvider, Outcome } from "../provider/index.ts";
import { MessageError } from "../error/error.ts";

/** The mail of an email's destination and content, without its key and date. */
type Composition = Omit<Mail, "key" | "date">;

/** Send email messages through a mail transport, keyed by each message's identifier. */
export function emailProvider(transport: MailTransport): MessageProvider {
    return {
        async send(message): Promise<Outcome> {
            // require an email message
            const { to, content } = message;
            if (to.channel !== "email" || content.channel !== "email") {
                throw new TypeError(`message '${message.id}' is not an email`);
            }

            // put a card on its letterhead, and send the email
            try {
                const composition = "sender" in to ? wrap(to, content) : compose(to, content);
                await transport.send({
                    ...composition,
                    key: message.id,
                    date: message.createdAt,
                });
            } catch (error) {
                // refuse by the failure's reason, with the SMTP reply code or AWS code apart
                if (MailError.is(error)) {
                    const code = readCode(error.data);

                    return Outcome.refuse({
                        reason: error.reason,
                        ...(code === undefined ? {} : { code }),
                        message: error.message,
                    });
                }
                throw error;
            }

            return { kind: "sent" };
        },
    };
}

/** Put a card to a person on the letterhead of Destack, and leave a text as written. */
function compose(
    { address, links }: Extract<Delivery, { readonly links: unknown }>,
    content: EmailContent,
): Composition {
    // send a text alone
    const { subject, text } = content;
    if (!("html" in content)) {
        return { to: address, subject, text };
    }

    // link the person's notification settings
    const letterhead = new Letterhead({
        title: "Destack",
        icon: new URL(links.icon),
        footer: { kind: "settings", url: new URL(links.settings) },
    });

    return { ...letterhead.wrap(content), to: address };
}

/** Put a card on the letterhead of its space. */
function wrap(
    { address, sender }: Extract<Delivery, { readonly sender: unknown }>,
    content: EmailContent,
): Composition {
    // require a card
    if (!("html" in content)) {
        throw MessageError.of("CONTENT_INVALID", "email content is invalid: not a card");
    }
    const { title, page, post } = sender;
    const letterhead = new Letterhead({ title, footer: { kind: "stop", url: new URL(page) } });

    return { ...letterhead.wrap(content), to: address, sender: title, stop: post };
}

/** Read a mail failure's provider code: the SMTP reply code, or SES's AWS error code. */
function readCode(data: SmtpReply | SesFailure | undefined): string | undefined {
    if (data === undefined) {
        return undefined;
    } else if ("code" in data) {
        return String(data.code);
    } else {
        return data.awsCode;
    }
}
