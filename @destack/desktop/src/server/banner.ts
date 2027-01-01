import { Subscription } from "@destack/object/client";
import { type DeviceClient } from "@destack/object/device";
import { type Message, message } from "@destack/message/client";
import { Banner, type Inbox, notice, notification } from "@destack/notification/client";
import type { receipt } from "@destack/object";
import { banners } from "@destack/notification/setting";
import { deviceSetting } from "@destack/setting/object";
import type { Identifier } from "@destack/schema";
import type { BannerAction, Command } from "../shell/index.ts";

/** The message statuses a desktop follows: sent to it, and delivered on it. */
const FOLLOWED_STATUSES: Message["status"][] = ["sent", "delivered"];

/** What the system's banners offer on a platform: actions and withdrawal only on macOS. */
export class BannerCapabilities {
    /** Whether a shown banner can be withdrawn. */
    readonly isWithdrawable: boolean;
    /** Whether a banner can offer actions. */
    readonly isActionable: boolean;

    /** Take what a platform's banners offer. */
    constructor(fields: Pick<BannerCapabilities, "isWithdrawable" | "isActionable">) {
        this.isWithdrawable = fields.isWithdrawable;
        this.isActionable = fields.isActionable;
    }

    /** Read what banners offer on a platform. */
    static of(platform: NodeJS.Platform): BannerCapabilities {
        const isApple = platform === "darwin";

        return new BannerCapabilities({ isWithdrawable: isApple, isActionable: isApple });
    }
}

/** A message to this desktop with its banner. */
export class BannerMessage {
    /** The message. */
    readonly id: Message["id"];
    /** Whether this desktop showed the banner before. */
    readonly isDelivered: boolean;
    /** The banner. */
    readonly banner: Banner;

    /** Take a message with its banner. */
    constructor(fields: Pick<BannerMessage, "id" | "isDelivered" | "banner">) {
        this.id = fields.id;
        this.isDelivered = fields.isDelivered;
        this.banner = fields.banner;
    }

    /** Follow a desktop's messages, its inbox and its banners setting. */
    static follow(
        inbox: DeviceClient<{
            readonly notification: typeof notification;
            readonly notice: typeof notice;
            readonly message: typeof message;
            readonly receipt: typeof receipt;
        }>,
        local: DeviceClient<{ readonly deviceSetting: typeof deviceSetting }>,
        signal: AbortSignal,
    ) {
        return Subscription.latest(
            {
                messages: inbox.message.findMany({ where: { status: { in: FOLLOWED_STATUSES } } }),
                notifications: inbox.notification.findMany({ with: { notice: true } }),
                receipts: inbox.receipt.findMany(),
                own: local.deviceSetting.findMany({ where: banners.reference }),
            },
            signal,
        );
    }

    /** Select a client's messages with unread notifications. */
    static select(
        messages: readonly Pick<Message, "id" | "to" | "source" | "status">[],
        inbox: Inbox,
        client: Identifier<"client">,
    ): BannerMessage[] {
        // index the inbox's unread entries by their notification
        const unread = new Map(
            inbox.entries
                .filter((entry) => entry.isUnread && !entry.isArchived)
                .map((entry) => [String(entry.notification.id), entry]),
        );

        // take the messages to this client whose notification is unread
        return messages.flatMap((row): BannerMessage[] => {
            const entry = unread.get(row.source.id);
            const isOwn = row.to.channel === "desktop" && row.to.client === client;

            return isOwn && entry !== undefined
                ? [
                      new BannerMessage({
                          id: row.id,
                          isDelivered: row.status === "delivered",
                          banner: Banner.of(entry.notification, entry.notice),
                      }),
                  ]
                : [];
        });
    }

    /** Find the last message of each notification. */
    static latest(messages: readonly BannerMessage[]): ReadonlyMap<string, BannerMessage> {
        // sort from oldest to newest
        const order = messages.toSorted((left, right) => (left.id < right.id ? -1 : 1));

        return new Map(order.map((each) => [each.banner.id, each]));
    }

    /** Plan the commands from the current banners to the latest ones. */
    static plan(
        current: ReadonlyMap<string, BannerMessage>,
        latest: ReadonlyMap<string, BannerMessage>,
        capabilities: BannerCapabilities,
    ): Command[] {
        // withdraw the old banners where the platform can
        const withdrawals = capabilities.isWithdrawable
            ? [...current.keys()]
                  .filter((id) => !latest.has(id))
                  .map((id): Command => ({ action: "banner.withdraw", id }))
            : [];

        // show the new messages
        const shows = [...latest.values()]
            .filter((each) => !each.isDelivered && current.get(each.banner.id)?.id !== each.id)
            .map(({ banner }): Command => ({
                action: "banner.show",
                id: banner.id,
                title: banner.title,
                ...(banner.subtitle === undefined ? {} : { subtitle: banner.subtitle }),
                body: banner.body,
                interruption: banner.interruption,
                actions: capabilities.isActionable
                    ? banner.actions.map((each) => BannerMessage.#action(each))
                    : [],
            }));

        return [...withdrawals, ...shows];
    }

    /** Write an action for the shell. */
    static #action(action: Banner["actions"][number]): BannerAction {
        return { ...action, isDestructive: action.isDestructive === true };
    }
}
