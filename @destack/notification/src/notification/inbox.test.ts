import { user } from "@destack/account/object";
import { Table } from "@destack/db";
import { PackageId } from "@destack/package";
import { present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { type Notice, notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { Inbox, InboxEntry, type InboxRow } from "./inbox.ts";

/** The space the notices are in. */
const SPACE = "space-01a2a3e4-0000-7000-8000-000000000001";

/** The revision a notice of an event tells of. */
const REVISION = schema
    .identifier("revision")
    .parse("revision-01a2a3e4-0000-7000-8000-000000000002");

/** The package of the notices' objects. */
const PACKAGE = PackageId.parse("package-01a2a3e4-0000-7000-8000-000000000003");

/** The person the notices are for. */
const ADA = user.reference(Scope.universe.id, "user-01a2a3e4-0000-7000-8000-000000000004");

/** Mark something as done. */
const DONE = { name: "task.complete", title: "Mark as done" };

/** Reply with a text. */
const REPLY = {
    name: "comment.reply",
    title: "Reply",
    text: { placeholder: "Reply", button: "Send" },
};

/** Read an entry of the inbox whose notice has some fields. */
function entryOf(given: Partial<Notice>): InboxEntry {
    const { notice: told, ...noted } = inboxRow(given);

    return new InboxEntry(noted, present(told, "the notice"), undefined, 0);
}

/** Read a notification with its notice, whose fields a test gives. */
function inboxRow(given: Partial<Notice>, digit = "1"): InboxRow {
    const common = { scope: SPACE, createdAt: 0, updatedAt: 0, revision: 1, labels: {} };
    const told = rowOf(notice.table, {
        ...common,
        id: "notice-01a2a3e4-0000-7000-8000-000000000005",
        recipient: ADA,
        actor: null,
        parent: { packageId: PACKAGE, type: "task", scope: SPACE, id: "task-1" },
        host: { packageId: PACKAGE, type: "task", scope: SPACE, id: "task-1" },
        packageId: PACKAGE,
        name: "overdue",
        thread: "task-1",
        reason: "assigned",
        revisionId: null,
        change: { title: "Plan", text: "" },
        count: 1,
        firstOccurredAt: 0,
        occurredAt: 0,
        title: "Overdue",
        body: "",
        icon: { icon: "clock" },
        summary: "",
        actions: [],
        interruption: "active",
        ...given,
    });
    const noted = rowOf(notification.table, {
        ...common,
        id: `notification-01a2a3e4-0000-7000-8000-00000000010${digit}`,
        plannedAt: 0,
        delivered: [],
        notice: notice.reference(SPACE, told.id),
    });

    return { ...noted, notice: told };
}

/** Read a row as its table selects it, every column absent unless given. */
function rowOf<Selected extends Parameters<typeof Table.selectSchema>[0]>(
    table: Selected,
    given: Readonly<Record<string, unknown>>,
) {
    const rows = Table.selectSchema(table);
    const empty = Object.fromEntries(Object.keys(rows.shape).map((key) => [key, null]));

    return rows.parse({ ...empty, detachedFields: [], ...given });
}

test("wait for the person on a state with a request or an action", () => {
    // tell states with a request, an action, a reply or neither, and an event
    const entries = [
        entryOf({ reason: "requested" }),
        entryOf({ actions: [DONE] }),
        entryOf({ actions: [REPLY] }),
        entryOf({}),
        entryOf({ revisionId: REVISION, reason: "requested", actions: [DONE] }),
    ];

    expect(entries.map((entry) => entry.isActionable)).toEqual([true, true, false, false, false]);
});

test("count the unread lines of one package", () => {
    // tell of a page, and of an object of another package
    const page = { packageId: PACKAGE, type: "page", scope: SPACE, id: "page-1" };
    const other = {
        ...page,
        packageId: PackageId.parse("package-01a0d462-1b26-7401-be27-6258e0a32141"),
    };
    const inbox = new Inbox(
        [
            inboxRow({ name: "comment", host: page, occurredAt: 1 }),
            inboxRow({ name: "assigned", host: other, occurredAt: 2 }, "2"),
        ],
        [],
        0,
    );

    expect([inbox.unread(), inbox.unread({ packageId: PACKAGE })]).toEqual([2, 1]);
});

test("list a line by object, and one for each that waits for the person", () => {
    // tell a page of its comments and reaction, a task of its assignment and two states
    const page = { packageId: PACKAGE, type: "page", scope: SPACE, id: "page-1" };
    const event = { revisionId: REVISION };
    const waiting = { name: "overdue", actions: [DONE] };
    const rows = [
        inboxRow({ ...event, name: "comment", host: page, occurredAt: 1 }),
        inboxRow({ ...event, name: "reaction", host: page, occurredAt: 5, interruption: "silent" }),
        inboxRow({ ...event, name: "mention", host: page, occurredAt: 3 }),
        inboxRow({ ...event, name: "assigned", occurredAt: 4 }),
        inboxRow({ ...waiting, occurredAt: 2 }),
        inboxRow({ ...waiting, name: "review", occurredAt: 1 }, "2"),
    ];
    const inbox = new Inbox(rows, [], 0);

    // expect the latest line first, and in each the strongest, then the latest
    expect({
        lines: inbox
            .groups()
            .map((line) => [
                line.host.id,
                line.entries.map((entry) => entry.notice.name),
                line.occurredAt,
                line.isActionable,
            ]),
        unread: inbox.unread(),
        silent: inbox.unread({ levels: ["silent"] }),
    }).toEqual({
        lines: [
            ["page-1", ["mention", "comment", "reaction"], 5, false],
            ["task-1", ["assigned"], 4, false],
            ["task-1", ["overdue"], 2, true],
            ["task-1", ["review"], 1, true],
        ],
        unread: 4,
        silent: 1,
    });
});
