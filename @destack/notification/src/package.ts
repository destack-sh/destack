import { DELIVER_CAPABILITY, PUSH_CAPABILITY } from "./message/recipient.ts";
import { user } from "@destack/account/object";
import { message, messageAttempt } from "@destack/message/object";
import { build, catalog, declaration } from "@destack/installation/object";
import { definePackage } from "@destack/object";
import { NotificationError } from "./error/error.ts";
import { notice } from "./object/notice.ts";
import { announcement } from "./object/announcement.ts";
import { notification } from "./object/notification.ts";
import { summary } from "./object/summary.ts";
import { receipt } from "./object/receipt.ts";
import { subscription } from "./object/subscription.ts";
import { t } from "@destack/locale";

/** The handle stacks install notifications by, and clients call a space's inbox through. */
export default definePackage({
    title: t.context("title")`Notifications`,
    description: t`Declare notifications, notify recipients, watch objects and deliver them as messages.`,
    icon: "bell",
    color: "purple",
    objects: [notice, announcement, subscription, notification, summary, receipt],
    access: {
        permissions: {
            space: {
                // plan notifications and summaries, expand announcements and send their messages in the space
                space: [
                    notification.permission("plan"),
                    summary.permission("plan"),
                    announcement.permission("expand"),
                    message.permission("send"),
                    message.permission("read"),
                    message.permission("control"),
                    messageAttempt.permission("record"),
                    // read the notifications installed builds declare, from their index
                    build.permission("read"),
                    declaration.permission("read"),
                    catalog.permission("read"),
                ],
            },
        },
    },
    capabilities: [
        {
            name: DELIVER_CAPABILITY,
            reason: t`Deliver your notifications by email, push and on your desktops`,
            permissions: { space: { universe: [user.permission("recipient")] } },
        },
        {
            name: PUSH_CAPABILITY,
            reason: t`Send notifications to your browsers and devices as pushes`,
            optional: true,
        },
    ],
    errors: NotificationError,
});
