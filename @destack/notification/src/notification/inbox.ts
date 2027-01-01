import { type MethodCall, type Receipt, receipt } from "@destack/object";
import { present } from "@destack/schema";
import { ObjectReference, type Subject } from "@destack/sync";
import {
    INTERRUPTION_LEVELS,
    type InterruptionLevel,
    type Notice,
    notice,
} from "../object/notice.ts";
import type { Notification } from "../object/notification.ts";

/** A notification as an inbox reads it, with its notice included. */
export type InboxRow = Omit<Notification, "notice"> & { readonly notice: Notice | null };

/** A person's receipt as an inbox reads it: the object read, and when. */
export type InboxReceipt = Pick<Receipt, "object" | "readAt">;

/** One notification in a person's inbox, with its notice and the state the two derive. */
export class InboxEntry {
    /** The person's state of the notice. */
    readonly notification: Omit<Notification, "notice">;
    /** What happened, as the home's replica stores it. */
    readonly notice: Notice;
    /** Whether the person has not read the notice's object since its last occurrence. */
    readonly isUnread: boolean;
    /** Whether the person archived it since its last occurrence. */
    readonly isArchived: boolean;
    /** Whether it is snoozed now. */
    readonly isSnoozed: boolean;
    /** Whether the delivery of the notice's last occurrence started. */
    readonly isPlanned: boolean;
    /** Whether it waits for the person: a state that lasts, with a request or an action. */
    readonly isActionable: boolean;

    /** Join a notification with its notice and its object's receipt, deriving the state now. */
    constructor(
        notification: Omit<Notification, "notice">,
        occurrence: Notice,
        mark: InboxReceipt | undefined,
        now: number,
    ) {
        // join the two
        this.notification = notification;
        this.notice = occurrence;

        // derive the read, archived and snoozed state against the last occurrence
        this.isUnread = mark === undefined || mark.readAt < occurrence.occurredAt;
        this.isArchived =
            notification.archivedAt !== null && notification.archivedAt >= occurrence.occurredAt;
        this.isSnoozed = notification.snoozedUntil !== null && notification.snoozedUntil > now;
        this.isPlanned = notification.plannedAt >= occurrence.occurredAt;

        // take a state that asks the person, or has an action that needs no text
        this.isActionable =
            occurrence.revisionId === null &&
            (occurrence.reason === "requested" ||
                occurrence.actions.some((action) => action.text === undefined));
    }

    /** Read a notification's entry with its notice, absent while the home lacks the notice. */
    static async read(
        context: Pick<MethodCall, "read" | "now">,
        notification: Notification,
    ): Promise<InboxEntry | undefined> {
        // read the notice, and the receipt of its object
        const occurrence = await context
            .read(notice)
            .findFirst({ where: { id: notification.notice.id } });
        if (occurrence === undefined) {
            return undefined;
        }
        const [mark] = await Inbox.receipts(context, [occurrence]);

        return new InboxEntry(notification, occurrence, mark, context.now);
    }

    /** The person the notification is for. */
    get person(): Subject {
        return this.notice.recipient;
    }
}

/** One line of an inbox: the notifications about one object, or one that waits for the person. */
export class InboxGroup {
    /** The notifications, the strongest first. */
    readonly entries: readonly InboxEntry[];

    /** Order the notifications about an object by their strength. */
    constructor(entries: readonly InboxEntry[]) {
        this.entries = entries.toSorted((one, other) => InboxGroup.#compare(one, other));
    }

    /** List notifications as lines: each that waits for the person alone, the rest by object. */
    static list(entries: readonly InboxEntry[]): readonly InboxGroup[] {
        const byKey = Map.groupBy(entries, (entry) => InboxGroup.#key(entry));

        return [...byKey.values()].map((each) => new InboxGroup(each));
    }

    /** Read what a notification shares with the others on its line. */
    static #key({ isActionable, notification, notice: { host } }: InboxEntry): string {
        return isActionable ? notification.id : ObjectReference.key(host);
    }

    /** What tells it from the other lines. */
    get key(): string {
        return InboxGroup.#key(this.first);
    }

    /** The strongest notification. */
    get first(): InboxEntry {
        return present(this.entries[0], "the first notification of a group");
    }

    /** The object. */
    get host(): Notice["host"] {
        return this.first.notice.host;
    }

    /** When the latest of them occurred. */
    get occurredAt(): number {
        return Math.max(...this.entries.map(({ notice: { occurredAt } }) => occurredAt));
    }

    /** Whether the person has not read one of them. */
    get isUnread(): boolean {
        return this.entries.some((entry) => entry.isUnread);
    }

    /** Whether it waits for the person. */
    get isActionable(): boolean {
        return this.first.isActionable;
    }

    /** Compare by how strongly each interrupts, then the latest. */
    static #compare(one: InboxEntry, other: InboxEntry): number {
        const levels = [one, other].map(({ notice: { interruption } }) =>
            INTERRUPTION_LEVELS.indexOf(interruption),
        );

        return (
            (levels[1] ?? 0) - (levels[0] ?? 0) || other.notice.occurredAt - one.notice.occurredAt
        );
    }
}

/** A person's inbox: their notifications joined with their notices, latest occurrence first. */
export class Inbox {
    /** The entries, latest occurrence first. */
    readonly entries: readonly InboxEntry[];

    /** Take notifications read with their notice, leaving out those whose notice left. */
    constructor(
        notifications: readonly InboxRow[],
        receipts: readonly InboxReceipt[],
        now: number,
    ) {
        // derive each notification's state against its notice and its object's receipt
        const marks = new Map(receipts.map((each) => [ObjectReference.key(each.object), each]));
        const entries = notifications.flatMap(({ notice: occurrence, ...notification }) =>
            occurrence === null
                ? []
                : [
                      new InboxEntry(
                          notification,
                          occurrence,
                          marks.get(ObjectReference.key(occurrence.parent)),
                          now,
                      ),
                  ],
        );

        // order the latest occurrence first
        this.entries = entries.toSorted(
            (left, right) => right.notice.occurredAt - left.notice.occurredAt,
        );
    }

    /** Read the receipts of one person's notices' objects. */
    static async receipts(
        context: Pick<MethodCall, "read">,
        occurrences: readonly Notice[],
    ): Promise<readonly Receipt[]> {
        // skip an empty inbox
        const [first] = occurrences;
        if (first === undefined) {
            return [];
        }

        return await context.read(receipt).findMany({
            where: {
                owner: { id: first.recipient.id },
                object: { id: { in: occurrences.map((each) => each.parent.id) } },
            },
        });
    }

    /** List the active entries: unarchived and unsnoozed. */
    active(): readonly InboxEntry[] {
        return this.entries.filter((entry) => !entry.isArchived && !entry.isSnoozed);
    }

    /** List the active entries as lines, the latest first. */
    groups(): readonly InboxGroup[] {
        return InboxGroup.list(this.active());
    }

    /** Count the unread lines, of one space, app or set of levels, or not muted, where given. */
    unread(
        filter: {
            readonly space?: string;
            readonly packageId?: string;
            readonly levels?: readonly InterruptionLevel[];
            readonly isMuted?: (occurrence: Notice) => boolean;
        } = {},
    ): number {
        const unread = this.active().filter(
            (entry) =>
                entry.isUnread &&
                (filter.space === undefined || entry.notice.scope === filter.space) &&
                (filter.packageId === undefined ||
                    entry.notice.host.packageId === filter.packageId) &&
                (filter.levels === undefined ||
                    filter.levels.includes(entry.notice.interruption)) &&
                filter.isMuted?.(entry.notice) !== true,
        );

        return InboxGroup.list(unread).length;
    }
}
