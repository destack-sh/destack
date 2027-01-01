import { client, space, user } from "@destack/account/object";
import { definePackage } from "@destack/object";
import { defineMail } from "@destack/email/declare";
import { MessageError } from "./error/error.ts";
import { endpoint, message, messageAttempt, task } from "./object/index.ts";
import { t } from "@destack/locale";

/** The capability through which the package reaches the hosts messages go to. */
export const DELIVER_CAPABILITY = "deliver";

/** The mail the package sends through, which its host binds to its provider. */
export const outboundMail = defineMail({ name: "outbound" });

/** The handle stores serve messages, their attempts and webhook endpoints through. */
export default definePackage({
    title: t.context("title")`Messages`,
    description: t`Send messages on a channel, email, push, webhook or a desktop.`,
    icon: "messages-square",
    color: "blue",
    objects: [message, messageAttempt, endpoint, ...task.objects],
    resources: [outboundMail],
    capabilities: [
        {
            name: DELIVER_CAPABILITY,
            reason: t`Deliver messages to webhooks, push services and email`,
            on: "install",
            sandbox: { network: { connect: ["*"] } },
            grants: {
                space: {
                    universe: [
                        user.permission("contact"),
                        client.permission("unsubscribe"),
                        space.permission("email"),
                    ],
                },
            },
        },
    ],
    errors: MessageError,
});
