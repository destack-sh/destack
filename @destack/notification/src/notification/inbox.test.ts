import { user } from "@destack/account/object";
import { Table } from "@destack/db";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { type Notice, notice } from "../object/notice.ts";
import { notification } from "../object/notification.ts";
import { InboxEntry } from "./inbox.ts";

/** The space the notices are in. */
const SPACE = "space-01a2a3e4-0000-7000-8000-000000000001";

/** The revision a notice of an event tells of. */
const REVISION = "revision-01a2a3e4-0000-7000-8000-000000000002";

/** The package of the notices' objects. */
const PACKAGE = "package-01a2a3e4-0000-7000-8000-000000000003";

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

/** Read an entry of the inbox whose notice tells a revision or a state, with some actions. */
function entryOf(revisionId: string | null, actions: Notice["actions"]): InboxEntry {
    const common = { scope: SPACE, createdAt: 0, updatedAt: 0, revision: 1, labels: {} };
    const told = rowOf(notice.table, {
        ...common,
        id: "notice-01a2a3e4-0000-7000-8000-000000000005",
        recipient: ADA,
        actor: ADA,
        parent: { packageId: PACKAGE, type: "task", scope: SPACE, id: "task-1" },
        host: { packageId: PACKAGE, type: "task", scope: SPACE, id: "task-1" },
        packageId: PACKAGE,
        name: "overdue",
        thread: "task-1",
        reason: "assigned",
        revisionId,
        change: { title: "Plan", text: "" },
        count: 1,
        firstOccurredAt: 0,
        occurredAt: 0,
        title: "A task of yours is overdue",
        body: "",
        icon: { icon: "clock" },
        summary: "",
        actions,
        interruption: "active",
    });
    const noted = rowOf(notification.table, {
        ...common,
        id: "notification-01a2a3e4-0000-7000-8000-000000000006",
        plannedAt: 0,
        delivered: [],
        notice: notice.reference(SPACE, told.id),
    });

    return new InboxEntry(noted, told, undefined, 0);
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

test("wait for the person on a state with an action", () => {
    // tell a state and an event, each with an action, a reply or neither
    const entries = [
        entryOf(null, [DONE]),
        entryOf(null, [REPLY]),
        entryOf(null, []),
        entryOf(REVISION, [DONE]),
    ];

    expect(entries.map((entry) => entry.isActionable)).toEqual([true, false, false, false]);
});
