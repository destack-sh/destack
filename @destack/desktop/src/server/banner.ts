import { installation } from "@destack/installation/object";
import type { ComputerDevice } from "@destack/machine/device";
import type { Workbench } from "../workload/workbench.ts";
import { Subscription } from "@destack/object/client";
import { type DeviceClient } from "@destack/object/device";
import { type Message, message } from "@destack/message/client";
import {
    notice,
    type Notice,
    NotificationContent,
    Inbox,
    notification,
} from "@destack/notification/client";
import type { receipt } from "@destack/object";
import { banners } from "@destack/notification/setting";
import { deviceSetting } from "@destack/setting/object";
import { type Identifier, present } from "@destack/schema";
import type { BannerAction, Command } from "../shell/index.ts";
import { DesktopError } from "../error/index.ts";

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

/** One system banner: a desktop message to this client, telling of an unread notice. */
export class Banner {
    /** The message. */
    readonly id: string;
    /** Whether its message was delivered on this desktop already. */
    readonly isDelivered: boolean;
    /** The notice the banner tells of. */
    readonly notice: Pick<
        Notice,
        "id" | "scope" | "packageId" | "change" | "title" | "body" | "actions" | "interruption"
    >;

    /** Take a message as its banner. */
    constructor(fields: Pick<Banner, "id" | "isDelivered" | "notice">) {
        this.id = fields.id;
        this.isDelivered = fields.isDelivered;
        this.notice = fields.notice;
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

    /** Select a client's messages whose notification is still unread in the inbox, as banners. */
    static select(
        messages: readonly Pick<Message, "id" | "to" | "source" | "status">[],
        inbox: Inbox,
        client: Identifier<"client">,
    ): Banner[] {
        // index the inbox's unread entries by their notification
        const unread = new Map(
            inbox.entries
                .filter((entry) => entry.isUnread && !entry.isArchived)
                .map((entry) => [String(entry.notification.id), entry]),
        );

        // take the messages to this client whose notification is unread
        return messages.flatMap((row): Banner[] => {
            const entry = unread.get(row.source.id);
            const isOwn = row.to.channel === "desktop" && row.to.client === client;

            return isOwn && entry !== undefined
                ? [
                      new Banner({
                          id: row.id,
                          isDelivered: row.status === "delivered",
                          notice: entry.notice,
                      }),
                  ]
                : [];
        });
    }

    /** List the new messages of the selected banners. */
    static received(shown: ReadonlyMap<string, Banner>, selected: readonly Banner[]): string[] {
        return selected.flatMap((banner) =>
            banner.isDelivered || shown.has(banner.id) ? [] : [banner.id],
        );
    }

    /** Plan the shell commands that make the shown banners match the selected ones. */
    static plan(
        shown: ReadonlyMap<string, Banner>,
        selected: readonly Banner[],
        capabilities: BannerCapabilities,
    ): Command[] {
        // withdraw the banners gone, on platforms whose banners withdraw
        const ids = new Set<string>(selected.map((banner) => banner.id));
        const withdrawn = capabilities.isWithdrawable
            ? [...shown.keys()]
                  .filter((id) => !ids.has(id))
                  .map((id): Command => ({ action: "banner.withdraw", id }))
            : [];

        // show each new banner the desktop never showed
        const shows = selected.flatMap((banner): Command[] => {
            if (shown.has(banner.id) || banner.isDelivered) {
                return [];
            }
            const { title, body } = NotificationContent.of(banner.notice).banner();

            return [
                {
                    action: "banner.show",
                    id: banner.id,
                    title,
                    body,
                    interruption: banner.notice.interruption,
                    actions: capabilities.isActionable
                        ? Banner.#actions(banner.notice.actions)
                        : [],
                },
            ];
        });

        return [...withdrawn, ...shows];
    }

    /** Answer the banner's action as the person on the notice it tells of. */
    async act(
        person: Pick<Workbench, "session" | "spaceAddress">,
        device: Pick<ComputerDevice, "open">,
        name: string,
        text?: string,
    ): Promise<void> {
        // find the installation declaring the notification in the notice's space
        const shown = this.notice;
        const address = await person.spaceAddress(shown.scope);
        await using stack = new AsyncDisposableStack();
        const installations = await device.open(
            person.session,
            { space: address },
            { installation },
            stack,
        );
        const declaring = await installations.installation.findFirst({
            where: { packageId: shown.packageId },
        });
        if (declaring === undefined) {
            throw DesktopError.of(
                "INSTALLATION_NOT_FOUND",
                `installation at '${address}' not found`,
            );
        }

        // run the action there as the person
        const notices = await device.open(
            person.session,
            {
                space: address,
                installation: present(declaring.name, `the name of installation ${declaring.id}`),
            },
            { notice },
            stack,
        );
        const submission = notices.notice.act({
            id: shown.id,
            action: name,
            ...(text === undefined ? {} : { text }),
        });
        await submission;
    }

    /** List a notice's actions as a banner offers them. */
    static #actions(actions: Notice["actions"]): BannerAction[] {
        return actions.map((action) => ({
            name: action.name,
            title: action.title,
            isDestructive: action.isDestructive === true,
            ...(action.text === undefined ? {} : { text: action.text }),
        }));
    }
}
