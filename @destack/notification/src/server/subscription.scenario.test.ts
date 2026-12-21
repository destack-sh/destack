import { relationship } from "@destack/object";
import { Role } from "@destack/access";
import { expect, test } from "@destack/test";
import { subscription } from "../object/index.ts";
import { draft, journal, outline } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("notify subscribers following all of each session of changes", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: draft.reference(scope.spaceId, plan.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // set a level on the draft as alice
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    const follow = (level: "all" | "participating" | "ignored") =>
        fixture.call("alice", subscription.call("create", { ...scope, parent, level }));

    // rename the draft as bob
    const rename = async (title: string) => {
        const current = await fixture.call("bob", draft.call("get", { ...scope, id: plan.id }));
        await fixture.call("bob", draft.call("update", { ...draft.target(current), title }));
        await fixture.simulation.idle();
    };
    const notices = async () =>
        (await fixture.noticesOf("alice")).map((row) => [
            row.recipient.id,
            row.actor.id,
            row.name,
            row.change.title,
            row.count,
        ]);
    const subscriptions = async () =>
        (await fixture.subscriptions()).map((row) => [row.owner.id, row.reason, row.level]);

    // notify alice only once she follows all
    await rename("Launch plan");
    const quiet = await notices();
    await follow("all");
    await fixture.wait(2);
    await rename("Launch plan v1");
    expect([quiet, await notices(), await subscriptions()]).toEqual([
        [],
        [[fixture.subject("alice").id, fixture.subject("bob").id, "change", "Launch plan v1", 1]],
        [
            [fixture.subject("alice").id, "author", "all"],
            [fixture.subject("bob").id, "participating", "participating"],
        ],
    ]);

    // ignore the draft as alice, hearing nothing of bob's next session
    await follow("ignored");
    await fixture.wait(2);
    await rename("Launch plan v2");
    expect((await notices()).map((row) => row[3])).toEqual(["Launch plan v1"]);
});

test("subscribe the author of an object only they read", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const diary = await fixture.call("alice", journal.call("create", { ...scope, title: "Diary" }));
    await fixture.call("alice", journal.call("update", { ...journal.target(diary), title: "Log" }));
    await fixture.simulation.idle();

    // subscribe only the author
    const subscriptions = (await fixture.subscriptions()).map((row) => [
        row.owner.id,
        row.reason,
        row.level,
    ]);
    expect([await fixture.notices(), subscriptions]).toEqual([
        [],
        [[fixture.subject("alice").id, "author", "participating"]],
    ]);
});

test("notify of changes to an untitled top outline", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const created = await fixture.call("alice", outline.call("create", { ...scope }));
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: outline.reference(scope.spaceId, created.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // follow all of the outline as alice, then set its goal as bob
    const parent = { packageId: outline.package.id, type: outline.name, id: created.id };
    await fixture.call("alice", subscription.call("create", { ...scope, parent, level: "all" }));
    await fixture.wait(2);
    const current = await fixture.call("bob", outline.call("get", { ...scope, id: created.id }));
    await fixture.call("bob", outline.call("update", { ...outline.target(current), goal: "Ship" }));
    await fixture.simulation.idle();

    // expect the change noticed, with no host read for a top outline
    const notices = (await fixture.noticesOf("alice")).map((row) => row.name);
    expect(notices).toEqual(["change"]);
});
