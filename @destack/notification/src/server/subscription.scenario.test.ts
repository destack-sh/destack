import { relationship, TITLE_LINE } from "@destack/object";
import { anyone, Role } from "@destack/access";
import { user } from "@destack/account/object";
import { Duration, present, Retention } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { expect, test } from "@destack/test";
import { type Notice, notice, subscription } from "../object/index.ts";
import { draft, journal, notesPackage, outline, shelf } from "../test/notes.ts";
import { type Person, TestNotification } from "../test/notification.ts";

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
            row.actor?.id,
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

test("notify of changes to an object in the trash", async () => {
    // share a draft with bob, and follow all of it as alice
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

    // rename it and move it to the trash as bob, before the notices of either
    await fixture.call("bob", draft.call("update", { ...draft.target(plan), title: "Trip" }));
    await fixture.call("bob", draft.call("delete", draft.target(plan)));
    await fixture.simulation.idle();

    // expect alice's notices, and bob subscribed by his changes
    const notices = await fixture.noticesOf("alice");
    const subscriptions = await fixture.subscriptions();
    const [alice, bob] = [fixture.subject("alice").id, fixture.subject("bob").id];
    expect({
        notices: notices.map((row) => [row.name, row.actor?.id, row.change.title, row.body]),
        subscriptions: subscriptions.map((row) => [row.owner.id, row.reason, row.level]),
    }).toEqual({
        notices: [["change", bob, "Trip", "Title: Plan → Trip"]],
        subscriptions: [
            [alice, "author", "all"],
            [bob, "participating", "participating"],
        ],
    });
});

test("skip an author who does not read the object", async () => {
    // rename the journal of alice as bob, who may only change it
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const diary = await fixture.call("alice", journal.call("create", { ...scope, title: "Diary" }));
    await fixture.space.role("keeper", [journal.permission("manage")], [fixture.subject("bob")]);
    await fixture.wait(2);
    await fixture.call("bob", journal.call("update", { ...journal.target(diary), title: "Log" }));
    await fixture.wait(2);

    // subscribe only alice
    const subscriptions = await fixture.subscriptions();
    expect(subscriptions.map((row) => [row.owner.id, row.reason])).toEqual([
        [fixture.subject("alice").id, "author"],
    ]);
});

test("notify nobody of a silent type", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const created = await fixture.call("alice", shelf.call("create", { ...scope, title: "Books" }));
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: shelf.reference(scope.spaceId, created.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // rename the shelf as bob
    const current = await fixture.call("bob", shelf.call("get", { ...scope, id: created.id }));
    await fixture.call("bob", shelf.call("update", { ...shelf.target(current), title: "Maps" }));
    await fixture.simulation.idle();

    // expect no notice, and no subscription of an author
    expect([await fixture.notices(), await fixture.subscriptions()]).toEqual([[], []]);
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
        ["bob made changes", "Title: Plan → Trip"],
        ["bob made changes", "Status: done → open"],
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
    expect(notices.map((row) => [row.name, row.actor?.id, row.change.title])).toEqual([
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

test("notify a subscriber of changes after they subscribed", async () => {
    // share a draft with bob and carol, and follow all of it as alice
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await share(fixture, plan.id);
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    const follow = (person: Person) =>
        fixture.call(person, subscription.call("create", { ...scope, parent, level: "all" }));
    const rename = (title: string) =>
        fixture.call("bob", draft.call("update", { ...scope, id: plan.id, title }));
    await follow("alice");
    await fixture.wait(2);

    // rename it as bob, then follow it as carol
    await rename("Launch");
    await fixture.wait(2);
    await follow("carol");

    // withdraw alice's notice, which notifies of the rename again
    await withdraw(fixture, await fixture.noticesOf("alice"));
    await fixture.simulation.idle();
    const again = await changes(fixture, "carol");

    // notify carol of the next rename
    await fixture.wait(20);
    await rename("Launch plan");
    await fixture.simulation.idle();
    expect({ again, next: await changes(fixture, "carol") }).toEqual({
        again: ["share Plan"],
        next: ["change Launch plan", "share Plan"],
    });
});

test("notify a subscriber of changes after they ignored an object", async () => {
    // share a draft with bob and carol, and follow all of it as alice
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await share(fixture, plan.id);
    const parent = { packageId: draft.package.id, type: draft.name, id: plan.id };
    const follow = (person: Person, level: "all" | "ignored") =>
        fixture.call(person, subscription.call("create", { ...scope, parent, level }));
    const rename = (title: string) =>
        fixture.call("bob", draft.call("update", { ...scope, id: plan.id, title }));
    await follow("alice", "all");
    await follow("carol", "ignored");
    await fixture.wait(2);

    // rename it while carol ignores it, then follow it as carol
    await rename("Launch");
    await fixture.wait(2);
    await follow("carol", "all");

    // withdraw alice's notice, which notifies of the rename again
    await withdraw(fixture, await fixture.noticesOf("alice"));
    await fixture.simulation.idle();
    const again = await changes(fixture, "carol");

    // notify carol of the next rename
    await fixture.wait(20);
    await rename("Launch plan");
    await fixture.simulation.idle();
    expect({ again, next: await changes(fixture, "carol") }).toEqual({
        again: ["share Plan"],
        next: ["change Launch plan", "share Plan"],
    });
});

test("notify a person of changes after the one that subscribed them", async () => {
    // assign a draft to carol, which subscribes them, then change its status as bob
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    await share(fixture, plan.id);
    await fixture.wait(5);
    const assignee = fixture.subject("carol");
    await fixture.call("alice", draft.call("update", { ...scope, id: plan.id, assignee }));
    await fixture.wait(10);
    await fixture.call("bob", draft.call("update", { ...scope, id: plan.id, status: "done" }));
    await fixture.wait(10);
    const before = await changes(fixture, "carol");

    // delete carol's subscription and notices, as before the job ran, which notifies of both again
    const rows = await fixture.subscriptions();
    const own = rows.find((row) => row.owner.id === assignee.id);
    const store = await fixture.space.store();
    await store.mutate(store.as(subscription), {
        id: RequestId.create(fixture.environment),
        calls: [subscription.call("delete", subscription.target(present(own, "a subscription")))],
    });
    await withdraw(fixture, await fixture.noticesOf("carol"));
    await fixture.simulation.idle();
    expect(await changes(fixture, "carol")).toEqual(before);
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

    // deliver it within two days, then pass the year it stays
    await fixture.wait(2 * 24 * 60);
    await fixture.wait(Duration.milliseconds(Retention.year) / 60_000);
    expect({ before, expired: await names(), refusals: fixture.space.takeRefusals() }).toEqual({
        before: { notices: ["change", "share"], inbox: ["change"] },
        expired: { notices: [], inbox: [] },
        refusals: [],
    });
});

/** Share a draft with bob and carol as its editors. */
async function share(fixture: TestNotification, id: string): Promise<void> {
    for (const person of ["bob", "carol"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: draft.reference(fixture.scope.spaceId, id),
                role: Role.EDITOR,
                subject: fixture.subject(person),
            }),
        );
    }
}

/** Withdraw the notices of changes, which notifies of the changes again. */
async function withdraw(fixture: TestNotification, notices: readonly Notice[]): Promise<void> {
    const store = await fixture.space.store();
    await store.mutate(store.as(notice), {
        id: RequestId.create(fixture.environment),
        calls: notices.map((row) => notice.call("withdraw", notice.target(row))),
    });
}

/** List what a person's notices tell, by name. */
async function changes(fixture: TestNotification, person: Person): Promise<readonly string[]> {
    const rows = await fixture.noticesOf(person);

    return rows.map((row) => `${row.name} ${row.change.title}`).toSorted();
}
