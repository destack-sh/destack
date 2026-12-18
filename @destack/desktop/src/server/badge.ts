import { type notice, Inbox, type notification } from "@destack/notification/client";
import type { receipt } from "@destack/object";
import type { message } from "@destack/message/client";
import { Subscription } from "@destack/object/client";
import type { DeviceClient } from "@destack/object/device";
import type { Shell } from "../shell/index.ts";

/** The application icon's badge: the unread count of the person's inbox. */
export class Badge {
    /** The native shell showing the badge. */
    readonly #shell: Shell;

    /** Show the badge through the shell. */
    constructor(shell: Shell) {
        this.#shell = shell;
    }

    /** Show the inbox's unread count as it changes, until aborted or its client fails. */
    async follow(
        inbox: DeviceClient<{
            readonly notification: typeof notification;
            readonly notice: typeof notice;
            readonly message: typeof message;
            readonly receipt: typeof receipt;
        }>,
        signal: AbortSignal,
    ): Promise<void> {
        // show each new count of unread notifications, as the notifications or receipts change
        const { clock } = inbox.$environment;
        const followed = Subscription.latest(
            {
                notifications: inbox.notification.findMany({ with: { notice: true } }),
                receipts: inbox.receipt.findMany(),
            },
            signal,
        );
        let shown: number | undefined;
        for await (const { notifications, receipts } of followed) {
            const count = new Inbox(notifications, receipts, clock.now()).unread();
            if (count !== shown) {
                shown = count;
                await this.show(count);
            }
        }
    }

    /** Show a count, clearing the badge at zero. */
    async show(count: number): Promise<void> {
        await this.#shell.send({ action: "badge.set", count: count === 0 ? null : count });
    }

    /** Clear the badge, as nobody is signed in to read it. */
    async clear(): Promise<void> {
        await this.show(0);
    }
}
