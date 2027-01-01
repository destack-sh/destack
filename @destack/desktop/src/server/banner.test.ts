import { testSimulation } from "@destack/object/test";
import type { Message } from "@destack/message/object";
import { Banner, type Notice, Inbox, Notification } from "@destack/notification/client";
import { notice, notification } from "@destack/notification/object";
import { Identifier, nth, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { BannerCapabilities, BannerMessage } from "./banner.ts";

/** What banners offer on macOS, where they withdraw and offer actions. */
const APPLE = BannerCapabilities.of("darwin");

/** The reply a mention offers, as its banner shows it. */
const REPLY = {
    name: "reply",
    title: "Reply",
    isDestructive: false,
    text: { placeholder: "Reply", button: "Send" },
};

/** The space the mentions happened in. */
const SPACE = schema.identifier("space").parse("space-019f5530-8000-7000-8000-000000000004");

/** The home storing the person's notifications and messages. */
const HOME = schema.identifier("space").parse("space-019f5530-8000-7000-8000-000000000005");

/** The package declaring the mentions. */
const PACKAGE = schema.identifier("package").parse("package-019f5530-8000-7000-8000-000000000009");

/** The desktop client the person signed in on. */
const CLIENT = schema.identifier("client").parse("client-019f5530-8000-7000-8000-000000000006");

/** When the mentions occurred: 2026-01-01 in epoch milliseconds. */
const OCCURRED_AT = 1_767_225_600_000;

/** The texts of a mention. */
type Occurrence = Pick<
    Notice,
    "id" | "scope" | "packageId" | "change" | "title" | "body" | "actions" | "interruption"
>;

/** A mention's notice as a banner shows it. */
function occurrence(id: string, body: string): Occurrence {
    return {
        id: schema.identifier("notice").parse(id),
        scope: SPACE,
        packageId: PACKAGE,
        change: { title: "Launch plan", text: body },
        title: "[Bob](destack:bob) mentioned you",
        body,
        interruption: "active",
        actions: [
            { name: "reply", title: "Reply", text: { placeholder: "Reply", button: "Send" } },
        ],
    };
}

/** Create a desktop message of a mention. */
function mention(
    id: string,
    body: string,
    options: { readonly of?: number; readonly isDelivered?: boolean } = {},
): BannerMessage {
    const digits = id.slice(-2);
    const row = occurrence(
        `notice-019f5530-8000-7000-8000-0000000000${options.of ?? digits}`,
        body,
    );

    return new BannerMessage({
        id: schema.identifier("message").parse(id),
        isDelivered: options.isDelivered === true,
        banner: Banner.of({ id: notificationOf(row.id), scope: HOME }, stored(row)),
    });
}

/** The columns every stored row has, written and managed by nobody at the occurrence. */
const AUDIT = {
    labels: {},
    revision: 1,
    createdAt: OCCURRED_AT,
    createdBy: null,
    updatedAt: OCCURRED_AT,
    updatedBy: null,
    managerInstallationId: null,
    managerPackageId: null,
    managerName: null,
    managerObject: null,
    detachedAt: null,
    detachedFields: [],
};

/** A mention's notice as the home's replica stores it, on its own document. */
function stored(occurred: Occurrence): Notice {
    return {
        ...AUDIT,
        ...occurred,
        parent: {
            packageId: PACKAGE,
            type: "document",
            scope: HOME,
            id: occurred.id.replace("notice-", "document-"),
        },
        recipient: {
            packageId: PACKAGE,
            type: "user",
            scope: HOME,
            id: "user-019f5530-8000-7000-8000-000000000007",
        },
        actor: {
            packageId: PACKAGE,
            type: "user",
            scope: HOME,
            id: "user-019f5530-8000-7000-8000-000000000010",
        },
        host: {
            packageId: PACKAGE,
            type: "document",
            scope: HOME,
            id: occurred.id.replace("notice-", "document-"),
        },
        packageId: PACKAGE,
        name: "mention",
        revisionId: schema
            .identifier("revision")
            .parse("revision-019f5530-8000-7000-8000-000000000011"),
        thread: occurred.id,
        reason: "mention",
        count: 1,
        firstOccurredAt: OCCURRED_AT,
        occurredAt: OCCURRED_AT,
        summary: occurred.title,
        icon: { icon: "at-sign" },
    };
}

/** The notification of a notice in this test's home. */
function notificationOf(noticeId: string): Identifier<"notification"> {
    return schema.identifier("notification").parse(noticeId.replace("notice-", "notification-"));
}

/** A person's state of a notice: when they archived it. */
function inboxState(occurred: Occurrence, archivedAt: number | null): Notification {
    return {
        ...AUDIT,
        id: notificationOf(occurred.id),
        scope: HOME,
        notice: notice.reference(HOME, occurred.id),
        archivedAt,
        snoozedUntil: null,
        snoozedAt: null,
        plannedAt: OCCURRED_AT,
        deliveryAt: null,
        delivered: [],
        summaryAt: null,
    };
}

/** Write the command that shows a mention on macOS. */
function shows({ banner }: BannerMessage, body: string) {
    return {
        action: "banner.show" as const,
        id: banner.id,
        title: "Bob mentioned you",
        subtitle: "Launch plan",
        body,
        interruption: "active" as const,
        actions: [REPLY],
    };
}

test("show each banner once", () => {
    const first = mention("message-019f5530-8000-7000-8000-000000000011", "the intro?");
    const second = mention("message-019f5530-8000-7000-8000-000000000012", "the outro?");
    const received = mention("message-019f5530-8000-7000-8000-000000000014", "the title?", {
        isDelivered: true,
    });

    // show both once, then withdraw the first
    const both = BannerMessage.latest([first, second]);
    expect([
        BannerMessage.plan(new Map(), BannerMessage.latest([first, second, received]), APPLE),
        BannerMessage.plan(both, both, APPLE),
        BannerMessage.plan(both, BannerMessage.latest([second]), APPLE),
    ]).toEqual([
        [shows(first, "the intro?"), shows(second, "the outro?")],
        [],
        [{ action: "banner.withdraw", id: first.banner.id }],
    ]);
});

test("replace a banner as its notice recurs", () => {
    const first = mention("message-019f5530-8000-7000-8000-000000000011", "the intro?");
    const second = mention("message-019f5530-8000-7000-8000-000000000012", "the outro?", {
        of: 11,
    });

    // show the second in place of the first
    const current = BannerMessage.latest([first]);
    const latest = BannerMessage.latest([second, first]);
    expect([
        BannerMessage.plan(current, latest, APPLE),
        BannerMessage.plan(new Map(), latest, APPLE),
    ]).toEqual([[{ ...shows(first, "the outro?") }], [{ ...shows(first, "the outro?") }]]);
});

test("show banners without actions", () => {
    const first = mention("message-019f5530-8000-7000-8000-000000000011", "the intro?");
    const current = BannerMessage.latest([first]);

    // show the mention without its reply, then leave its banner once the message is gone
    expect([
        BannerMessage.plan(new Map(), current, BannerCapabilities.of("win32")),
        BannerMessage.plan(current, new Map(), BannerCapabilities.of("linux")),
    ]).toEqual([[{ ...shows(first, "the intro?"), actions: [] }], []]);
});

/** A message of a notice's notification to a destination. */
function sentMessage(
    id: string,
    occurred: Occurrence,
    to: Message["to"],
    status: Message["status"] = "sent",
): Pick<Message, "id" | "to" | "source" | "status"> {
    return {
        id: schema.identifier("message").parse(id),
        to,
        status,
        source: notification.reference(HOME, notificationOf(occurred.id)),
    };
}

test("select unread messages", () => {
    // run in a separate world
    const world = testSimulation().environment("test");

    // store three notices and their notifications: unread, read through its document's receipt, and archived
    const unread = occurrence("notice-019f5530-8000-7000-8000-000000000001", "the intro?");
    const read = occurrence("notice-019f5530-8000-7000-8000-000000000002", "the outro?");
    const archived = occurrence("notice-019f5530-8000-7000-8000-000000000003", "the title?");
    const rows = [
        { ...inboxState(unread, null), notice: stored(unread) },
        { ...inboxState(read, null), notice: stored(read) },
        { ...inboxState(archived, OCCURRED_AT + 1), notice: stored(archived) },
    ];
    const receipts = [{ object: stored(read).parent, readAt: OCCURRED_AT + 1 }];

    // send a message of each to this desktop, one to another desktop, and one by email
    const desktop = { channel: "desktop", client: CLIENT } as const;
    const other = { channel: "desktop", client: Identifier.create("client", world) } as const;
    const messages = [
        sentMessage("message-019f5530-8000-7000-8000-000000000011", unread, desktop, "delivered"),
        sentMessage("message-019f5530-8000-7000-8000-000000000012", read, desktop),
        sentMessage("message-019f5530-8000-7000-8000-000000000013", archived, desktop),
        sentMessage("message-019f5530-8000-7000-8000-000000000014", unread, other),
        sentMessage("message-019f5530-8000-7000-8000-000000000015", unread, {
            channel: "email",
            user: Identifier.create("user", world),
        }),
    ];

    // select the unread one to this desktop, received already
    expect(BannerMessage.select(messages, new Inbox(rows, receipts, OCCURRED_AT), CLIENT)).toEqual([
        new BannerMessage({
            id: nth(messages, 0).id,
            isDelivered: true,
            banner: Banner.of({ id: notificationOf(unread.id), scope: HOME }, stored(unread)),
        }),
    ]);
});
