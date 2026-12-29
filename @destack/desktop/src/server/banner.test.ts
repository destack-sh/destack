import { testSimulation } from "@destack/object/test";
import type { Message } from "@destack/message/object";
import { type Notice, Inbox, Notification } from "@destack/notification/client";
import { notice, notification } from "@destack/notification/object";
import { Identifier, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Banner, BannerCapabilities } from "./banner.ts";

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

/** A mention's notice as a banner shows it. */
function occurrence(id: string, body: string): Banner["notice"] {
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

/** A desktop message of a mention, shown already where received. */
function mention(id: string, body: string, isDelivered = false): Banner {
    return new Banner({
        id,
        isDelivered,
        notice: occurrence("notice-019f5530-8000-7000-8000-000000000001", body),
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
function stored(occurred: Banner["notice"]): Notice {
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
        change: { title: occurred.title, text: occurred.body },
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
function inboxState(occurred: Banner["notice"], archivedAt: number | null): Notification {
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

test("show each banner once", () => {
    const first = mention(
        "message-019f5530-8000-7000-8000-000000000001",
        "can you check the intro?",
    );
    const second = mention("message-019f5530-8000-7000-8000-000000000002", "and the outro?");
    const received = mention(
        "message-019f5530-8000-7000-8000-000000000004",
        "and the title?",
        true,
    );

    // show both, then nothing for the same rows, then withdraw the first once it is gone
    const shown = new Map([[first.id, first]]);
    expect([
        Banner.plan(new Map(), [first, second, received], APPLE),
        Banner.plan(new Map([...shown, [second.id, second]]), [first, second], APPLE),
        Banner.plan(new Map([...shown, [second.id, second]]), [second], APPLE),
    ]).toEqual([
        [
            {
                action: "banner.show",
                id: first.id,
                title: "Launch plan",
                body: "Bob mentioned you\ncan you check the intro?",
                interruption: "active",
                actions: [REPLY],
            },
            {
                action: "banner.show",
                id: second.id,
                title: "Launch plan",
                body: "Bob mentioned you\nand the outro?",
                interruption: "active",
                actions: [REPLY],
            },
        ],
        [],
        [{ action: "banner.withdraw", id: first.id }],
    ]);
});

test("pass over banners while the desktop shows none", () => {
    const shown = mention("message-019f5530-8000-7000-8000-000000000001", "the intro?");
    const fresh = mention("message-019f5530-8000-7000-8000-000000000002", "the outro?");
    const delivered = mention("message-019f5530-8000-7000-8000-000000000003", "the title?", true);

    // plan zero new banners, and record the new message received
    const before = new Map([[shown.id, shown]]);
    expect({
        commands: Banner.plan(before, [], APPLE),
        received: Banner.received(before, [shown, fresh, delivered]),
    }).toEqual({
        commands: [{ action: "banner.withdraw", id: shown.id }],
        received: [fresh.id],
    });
});

test("show banners without actions", () => {
    const first = mention(
        "message-019f5530-8000-7000-8000-000000000001",
        "can you check the intro?",
    );

    // show the mention without its reply, then leave its banner once the message is gone
    const windows = Banner.plan(new Map(), [first], BannerCapabilities.of("win32"));
    const gone = Banner.plan(new Map([[first.id, first]]), [], BannerCapabilities.of("linux"));
    expect([windows, gone]).toEqual([
        [
            {
                action: "banner.show",
                id: first.id,
                title: "Launch plan",
                body: "Bob mentioned you\ncan you check the intro?",
                interruption: "active",
                actions: [],
            },
        ],
        [],
    ]);
});

/** A message of a notice's notification to a destination. */
function sentMessage(
    id: string,
    occurred: Banner["notice"],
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
    expect(Banner.select(messages, new Inbox(rows, receipts, OCCURRED_AT), CLIENT)).toEqual([
        new Banner({
            id: "message-019f5530-8000-7000-8000-000000000011",
            isDelivered: true,
            notice: stored(unread),
        }),
    ]);
});

test("withdraw banners on sign-out", () => {
    const first = mention("message-019f5530-8000-7000-8000-000000000001", "the intro?");
    const second = mention("message-019f5530-8000-7000-8000-000000000002", "the outro?");

    // plan no banners over both shown
    const shown = new Map([
        [first.id, first],
        [second.id, second],
    ]);
    expect(Banner.plan(shown, [], APPLE)).toEqual([
        { action: "banner.withdraw", id: first.id },
        { action: "banner.withdraw", id: second.id },
    ]);
});
