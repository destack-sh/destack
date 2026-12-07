import type { MethodContext } from "@destack/object";
import type { Subject } from "@destack/sync";
import { Notice, notice } from "../object/notice.ts";
import type { Notification } from "../object/notification.ts";

/** A notification as an inbox reads it, with its notice included. */
export type InboxRow = Omit<Notification, "notice"> & { readonly notice: Notice | null };

/** One notification in a person's inbox, with its notice and the state the two derive. */
export class InboxEntry {
    /** The person's state of the notice. */
    readonly notification: Omit<Notification, "notice">;
    /** What happened, as the home's replica stores it. */
    readonly notice: Notice;
    /** Whether the person has not read its last occurrence. */
    readonly isUnread: boolean;
    /** Whether the person archived it since its last occurrence. */
    readonly isArchived: boolean;
    /** Whether it is snoozed now. */
    readonly isSnoozed: boolean;
    /** Whether the delivery of the notice's last occurrence started. */
    readonly isPlanned: boolean;

    /** Join a notification with its notice, deriving the person's state of it now. */
    constructor(notification: Omit<Notification, "notice">, occurrence: Notice, now: number) {
        // join the two
        this.notification = notification;
        this.notice = occurrence;

        // derive the read, archived and snoozed state against the last occurrence
        this.isUnread = notification.readAt === null || notification.readAt < occurrence.occurredAt;
        this.isArchived =
            notification.archivedAt !== null && notification.archivedAt >= occurrence.occurredAt;
        this.isSnoozed = notification.snoozedUntil !== null && notification.snoozedUntil > now;
        this.isPlanned = notification.plannedAt >= occurrence.occurredAt;
    }

    /** Read a notification's entry with its notice, absent while the home lacks the notice. */
    static async read(
        context: Pick<MethodContext, "read" | "now">,
        notification: Notification,
    ): Promise<InboxEntry | undefined> {
        const occurrence = await context
            .read(notice)
            .findFirst({ where: { id: notification.notice.id } });

        return occurrence === undefined
            ? undefined
            : new InboxEntry(notification, occurrence, context.now);
    }

    /** The person the notification is for. */
    get person(): Subject {
        return this.notice.recipient;
    }
}

/** A person's inbox: their notifications joined with their notices, latest occurrence first. */
export class Inbox {
    /** The entries, latest occurrence first. */
    readonly entries: readonly InboxEntry[];

    /** Take notifications read with their notice, leaving out those whose notice left. */
    constructor(notifications: readonly InboxRow[], now: number) {
        // derive each notification's state against its notice
        const entries = notifications.flatMap(({ notice: occurrence, ...notification }) =>
            occurrence === null ? [] : [new InboxEntry(notification, occurrence, now)],
        );

        // order the latest occurrence first
        this.entries = entries.toSorted(
            (left, right) => right.notice.occurredAt - left.notice.occurredAt,
        );
    }

    /** List the active entries: unarchived and unsnoozed. */
    active(): readonly InboxEntry[] {
        return this.entries.filter((entry) => !entry.isArchived && !entry.isSnoozed);
    }

    /** Count the unread entries, of one space or app where given. */
    unread(filter: { readonly space?: string; readonly packageId?: string } = {}): number {
        return this.active().filter(
            (entry) =>
                entry.isUnread &&
                (filter.space === undefined || entry.notice.scope === filter.space) &&
                (filter.packageId === undefined || entry.notice.packageId === filter.packageId),
        ).length;
    }
}
