import { expect, test } from "@destack/test";
import { receipt, subscription } from "../object/index.ts";
import { document, documentParent } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("read an object's notifications through its receipt", async () => {
    await using fixture = await TestNotification.open();
    const create = (title: string) =>
        fixture.call("alice", document.call("create", { ...fixture.scope, title }));
    const plan = await create("Launch plan");
    const notes = await create("Notes");
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );

    // publish the plan as bob, notifying alice
    await fixture.call(
        "bob",
        document.call("publish", { ...fixture.scope, id: plan.id, state: "publishing" }),
    );
    await fixture.simulation.idle();
    expect((await fixture.inbox("alice")).unread()).toBe(1);

    // read the plan from alice's home, which reads its notification
    const read = (id: string) =>
        fixture.call(
            "alice",
            receipt.call("create", {
                ...fixture.homeScope("alice"),
                object: { ...documentParent(id).parent, scope: fixture.scope.spaceId },
            }),
        );
    const first = fixture.clock.now();
    const marked = await read(plan.id);
    const inbox = await fixture.inbox("alice");
    expect([inbox.unread(), inbox.entries.map((entry) => entry.notification.readAt)]).toEqual([
        0,
        [first],
    ]);

    // read the notes, then the plan again, moving its one receipt
    await fixture.wait(1);
    const second = fixture.clock.now();
    await read(notes.id);
    await fixture.wait(1);
    const third = fixture.clock.now();
    const again = await read(plan.id);
    expect(again.id).toBe(marked.id);

    // list alice's receipts, the latest read first
    const { database } = (await fixture.home("alice")).space;
    const rows = await database.select().from(receipt.table);
    const recent = rows
        .toSorted((left, right) => right.updatedAt - left.updatedAt)
        .map((row) => [row.objectId, row.updatedAt]);
    expect(recent).toEqual([
        [plan.id, third],
        [notes.id, second],
    ]);

    // leave the notification read once, at the first read
    const entries = (await fixture.inbox("alice")).entries;
    expect(entries.map((entry) => entry.notification.readAt)).toEqual([first]);
});
