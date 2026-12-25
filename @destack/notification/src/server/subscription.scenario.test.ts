import { relationship, TITLE_LINE } from "@destack/object";
import { anyone, Role } from "@destack/access";
import { user } from "@destack/account/object";
import { expect, test } from "@destack/test";
import { subscription } from "../object/index.ts";
import { draft, journal, notesPackage, outline } from "../test/notes.ts";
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

test("tell who changed what, with the values before and after", async () => {
    // let bob edit alice's draft, and follow all of it as alice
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
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    await fixture.call("alice", subscription.call("create", { ...scope, parent, level: "all" }));
    await fixture.simulation.idle();

    // rename it, then finish and reopen it in sessions of their own
    const change = async (fields: {
        readonly title?: string;
        readonly status?: "open" | "done";
    }) => {
        const current = await fixture.call("bob", draft.call("get", { ...scope, id: plan.id }));
        await fixture.call("bob", draft.call("update", { ...draft.target(current), ...fields }));
        await fixture.wait(2);
        const told = (await fixture.noticesOf("alice")).find((row) => row.name === "change");

        return [TITLE_LINE.plain(told?.title ?? ""), told?.body];
    };
    const renamed = await change({ title: "Trip" });
    await change({ status: "done" });
    const reopened = await change({ status: "open" });
    expect([renamed, reopened]).toEqual([
        ["bob renamed Trip", "Was “Plan”"],
        ["bob changed Trip", "Status: done → open"],
    ]);
});

test("keep the profile of someone who has only a link", async () => {
    // let anyone edit alice's draft, and follow all of it as alice
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: draft.reference(scope.spaceId, plan.id),
            role: Role.EDITOR,
            subject: anyone.reference("*", "*"),
        }),
    );
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    await fixture.call("alice", subscription.call("create", { ...scope, parent, level: "all" }));
    await fixture.simulation.idle();

    // rename it as a person the space has never seen
    const stranger = await fixture.space.universe.signIn("stranger@example.test");
    const { draft: drafts } = fixture.space.person(stranger).client(notesPackage);
    await drafts.update({ ...scope, id: plan.id, title: "Trip" });
    await fixture.wait(1);
    const notices = await fixture.noticesOf("alice");
    expect(notices.map((row) => [row.name, row.actor.id, row.change.title])).toEqual([
        ["change", stranger.id, "Trip"],
    ]);

    // keep their profile once the one read for their call expired
    await fixture.wait(30);
    const profiles = await fixture.space.database
        .snapshot()
        .read(user.table)
        .findMany({ where: { id: stranger.id } });
    expect(profiles.map((row) => row.id)).toEqual([stranger.id]);
});

test("remove a notice for good once it expires", async () => {
    // notify alice of a rename by bob, in her home as well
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
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    await fixture.call("alice", subscription.call("create", { ...scope, parent, level: "all" }));
    await fixture.wait(2);
    await fixture.call("bob", draft.call("update", { ...scope, id: plan.id, title: "Launch" }));
    await fixture.simulation.idle();
    const names = async () => ({
        notices: (await fixture.notices()).map((row) => row.name).toSorted(),
        inbox: (await fixture.inbox("alice")).entries.map((entry) => entry.notice.name),
    });
    const before = await names();

    // deliver it within two days, then pass the 180 days it stays
    await fixture.wait(2 * 24 * 60);
    await fixture.wait(179 * 24 * 60);
    expect({ before, expired: await names(), refusals: fixture.space.takeRefusals() }).toEqual({
        before: { notices: ["change", "share"], inbox: ["change"] },
        expired: { notices: [], inbox: [] },
        refusals: [],
    });
});
