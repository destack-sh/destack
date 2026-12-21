import { Role } from "@destack/access";
import { expect, test } from "@destack/test";
import { receipt, relationship } from "@destack/object";
import { subscription } from "../object/index.ts";
import { document, documentParent } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("read an object's notifications through its receipt", async () => {
    await using fixture = await TestNotification.open();
    const create = (title: string) =>
        fixture.call("alice", document.call("create", { ...fixture.scope, title, body: [] }));
    const plan = await create("Launch plan");
    const notes = await create("Notes");
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );
    const publish = async (state: "publishing" | "failed") => {
        await fixture.call(
            "bob",
            document.call("update", { ...fixture.scope, id: plan.id, state }),
        );
        await fixture.simulation.idle();
    };
    const read = (id: string) =>
        fixture.call(
            "alice",
            receipt.call("create", {
                scope: fixture.homeScope("alice").spaceId,
                object: { ...documentParent(id).parent, scope: fixture.scope.spaceId },
            }),
        );
    const unread = async () => (await fixture.inbox("alice")).unread();

    // publish the plan as bob
    await publish("publishing");
    const before = await unread();
    const first = fixture.clock.now();
    const marked = await read(plan.id);
    const after = await unread();

    // read the notes, then the plan again, moving its one receipt
    await fixture.wait(1);
    const second = fixture.clock.now();
    await read(notes.id);
    await fixture.wait(1);
    const third = fixture.clock.now();
    const again = await read(plan.id);

    // count the notification unread until alice reads it
    await fixture.wait(1);
    await publish("failed");
    const recurred = await unread();
    await read(plan.id);
    const reread = await unread();

    // keep one receipt per object, each at its last read
    const { database } = (await fixture.home("alice")).space;
    const rows = await database.select().from(receipt.table);
    expect({
        unread: [before, after, recurred, reread],
        isSame: again.id === marked.id,
        readAt: [marked.readAt, again.readAt],
        objects: rows.map((row) => row.objectId).toSorted(),
        notes: rows.filter((row) => row.objectId === notes.id).map((row) => row.readAt),
    }).toEqual({
        unread: [1, 0, 1, 0],
        isSame: true,
        readAt: [first, third],
        objects: [plan.id, notes.id].toSorted(),
        notes: [second],
    });
});
