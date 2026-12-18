import { DELIVER_CAPABILITY } from "./message/recipient.ts";
import { user } from "@destack/account/object";
import { message, messageAttempt } from "@destack/message/object";
import { build, catalog, declaration } from "@destack/installation/object";
import { definePackage } from "@destack/object";
import { NotificationError } from "./error/error.ts";
import { notice } from "./object/notice.ts";
import { notification } from "./object/notification.ts";
import { summary } from "./object/summary.ts";
import { receipt } from "./object/receipt.ts";
import { subscription } from "./object/subscription.ts";
import { t } from "@destack/locale";

/** The handle stacks install notifications by, and clients call a space's inbox through. */
export default definePackage({
    title: t.context("title")`Notifications`,
    description: t`Declare notifications, notify recipients, watch objects and deliver them as messages.`,
    icon: "app/notification",
    color: "red",
    objects: [notice, subscription, notification, summary, receipt],
    capabilities: [
        {
            name: "main",
            reason: t`Plan notifications and send their messages in the space`,
            on: "install",
            grants: {
                space: {
                    // plan and send messages
                    space: [
                        notification.permission("write"),
                        summary.permission("write"),
                        message.permission("create"),
                        message.permission("read"),
                        message.permission("control"),
                        messageAttempt.permission("create"),
                        // read the notifications installed builds declare, from their index
                        build.permission("read"),
                        declaration.permission("read"),
                        catalog.permission("read"),
                    ],
                },
            },
        },
        {
            name: DELIVER_CAPABILITY,
            reason: t`Deliver your notifications by email, push and on your desktops`,
            on: "install",
            grants: { space: { universe: [user.permission("contact")] } },
        },
    ],
    errors: NotificationError,
});
