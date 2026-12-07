import { expect, test } from "@destack/test";
import { subscription } from "../object/index.ts";
import { draft, journal } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("notify subscribers of each session of changes", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await fixture.call(
        "alice",
        draft.call("grant", {
            ...scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // rename the draft as bob, notifying its author alice
    const rename = async (title: string) => {
        const current = await fixture.call("bob", draft.call("get", { ...scope, id: plan.id }));
        await fixture.call("bob", draft.call("update", { ...draft.target(current), title }));
        await fixture.simulation.idle();
    };
    await rename("Launch plan");
    const notices = async () =>
        (await fixture.notices()).map((row) => [
            row.recipient.id,
            row.actor.id,
            row.name,
            row.payload,
            row.count,
        ]);
    expect(await notices()).toEqual([
        [
            fixture.subject("alice").id,
            fixture.subject("bob").id,
            "changed",
            { title: "Launch plan" },
            1,
        ],
    ]);

    // subscribe the author and the editor, the author's subscription listed first
    const subscriptions = async () =>
        (await fixture.subscriptions()).map((row) => [row.owner.id, row.reason, row.state]);
    expect(await subscriptions()).toEqual([
        [fixture.subject("alice").id, "author", "subscribed"],
        [fixture.subject("bob").id, "participating", "subscribed"],
    ]);

    // ignore the draft as alice, hearing nothing of bob's next session
    await fixture.call(
        "alice",
        subscription.call("create", {
            ...scope,
            parent: { packageId: draft.package.id, type: draft.name, id: plan.id },
            state: "ignored",
        }),
    );
    await fixture.wait(2);
    await rename("Launch plan v2");
    expect([await notices(), await subscriptions()]).toEqual([
        [
            [
                fixture.subject("alice").id,
                fixture.subject("bob").id,
                "changed",
                { title: "Launch plan" },
                1,
            ],
        ],
        [
            [fixture.subject("alice").id, "author", "ignored"],
            [fixture.subject("bob").id, "participating", "subscribed"],
        ],
    ]);
});

test("skip changes to types without subscriptions", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const diary = await fixture.call("alice", journal.call("create", { ...scope, title: "Diary" }));
    await fixture.call("alice", journal.call("update", { ...journal.target(diary), title: "Log" }));
    await fixture.simulation.idle();

    expect([await fixture.notices(), await fixture.subscriptions()]).toEqual([[], []]);
});
