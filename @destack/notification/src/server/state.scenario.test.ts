import { relationship } from "@destack/object";
import { Role } from "@destack/access";
import { expect, test } from "@destack/test";
import { NotificationContent } from "../notification/content.ts";
import { draft, folder, job } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("tell an assignee while a draft is due and overdue", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // share a draft of alice with bob and carol
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    for (const person of ["bob", "carol"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: draft.reference(scope.spaceId, plan.id),
                role: Role.EDITOR,
                subject: fixture.subject(person),
            }),
        );
    }

    // change the draft, and read who hears of its deadline
    const change = async (fields: {
        readonly assignee?: ReturnType<typeof fixture.subject>;
        readonly status?: "open" | "done";
        readonly dueAt?: number;
    }) => {
        const current = await fixture.call("alice", draft.call("get", { ...scope, id: plan.id }));
        await fixture.call("alice", draft.call("update", { ...draft.target(current), ...fields }));
        await fixture.simulation.idle();
    };
    const people = new Map(
        (["alice", "bob", "carol"] as const).map((name) => [fixture.subject(name).id, name]),
    );
    const told = async () =>
        (await fixture.notices())
            .filter((row) => ["draftDue", "draftOverdue"].includes(row.name))
            .map((row) => [
                people.get(row.recipient.id),
                row.name,
                NotificationContent.of(row).line(),
                row.actor,
            ]);

    // tell nobody two days before the deadline
    const day = 24 * 60;
    const dueAt = fixture.clock.now() + 2 * day * 60_000;
    await change({ assignee: fixture.subject("bob"), dueAt });
    const early = await told();

    // tell the assignee within a day of it, and that it passed, by the time alone
    await fixture.reach(dueAt - 60_000);
    const due = await told();
    await fixture.reach(dueAt + 60_000);
    const overdue = await told();
    expect([early, due, overdue]).toEqual([
        [],
        [["bob", "draftDue", "Plan: Due soon", null]],
        [["bob", "draftOverdue", "Plan: Overdue", null]],
    ]);

    // move it with the assignee, withdraw it once done, and tell it again once reopened
    await change({ assignee: fixture.subject("carol") });
    const moved = await told();
    await change({ status: "done" });
    const done = await told();
    await change({ status: "open" });
    const reopened = await told();

    // withdraw it once archived
    const current = await fixture.call("alice", draft.call("get", { ...scope, id: plan.id }));
    await fixture.call("alice", draft.call("archive", draft.target(current)));
    await fixture.simulation.idle();
    const archived = await told();
    const carol = [["carol", "draftOverdue", "Plan: Overdue", null]];
    expect([moved, done, reopened, archived]).toEqual([carol, [], carol, []]);
});

test("tell a folder's owner of others' open drafts", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // share a folder of alice with bob and carol
    const plans = await fixture.call("alice", folder.call("create", { ...scope, title: "Plans" }));
    const parent = folder.reference(scope.spaceId, plans.id);
    for (const person of ["bob", "carol"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: parent,
                role: Role.EDITOR,
                subject: fixture.subject(person),
            }),
        );
    }

    // create drafts in it and close them, and read what the owner hears
    const told = async () => {
        await fixture.simulation.idle();

        return (await fixture.notices())
            .filter((row) => row.name === "folderOpen")
            .map((row) => [row.recipient.id, NotificationContent.of(row).line(), row.count]);
    };
    const create = (person: "alice" | "bob" | "carol", title: string) =>
        fixture.call(person, draft.call("create", { ...scope, title, folder: parent }));
    const close = async (person: "bob" | "carol", id: Awaited<ReturnType<typeof create>>["id"]) => {
        const current = await fixture.call(person, draft.call("get", { ...scope, id }));
        await fixture.call(
            person,
            draft.call("update", { ...draft.target(current), status: "done" }),
        );
    };

    // tell nobody of the owner's own draft, then of one person's and two people's
    await create("alice", "Own");
    const own = await told();
    const memo = await create("bob", "Memo");
    const one = await told();
    const note = await create("carol", "Note");
    const two = await told();

    // go back to one person, and withdraw it with the last open draft
    await close("carol", note.id);
    const back = await told();
    await close("bob", memo.id);
    const none = await told();
    const alice = fixture.subject("alice").id;
    const [bob, others] = ["Plans: bob left drafts", "Plans: carol and 1 other left drafts"];
    expect([own, one, two, back, none]).toEqual([
        [],
        [[alice, bob, 1]],
        [[alice, others, 2]],
        [[alice, bob, 1]],
        [],
    ]);
});

test("tell each assignee once the day is over in their time zone", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // give bob and carol a draft each, a third of a day behind UTC and half a day ahead of it
    const zones = { bob: "America/Los_Angeles", carol: "Pacific/Auckland" } as const;
    for (const person of ["bob", "carol"] as const) {
        await fixture.contact(person, { timeZone: zones[person] });
        const plan = await fixture.call("alice", draft.call("create", { ...scope, title: person }));
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: draft.reference(scope.spaceId, plan.id),
                role: Role.EDITOR,
                subject: fixture.subject(person),
            }),
        );
        const current = await fixture.call("alice", draft.call("get", { ...scope, id: plan.id }));
        const assignee = fixture.subject(person);
        await fixture.call(
            "alice",
            draft.call("update", { ...draft.target(current), assignee, sendOn: "2026-09-28" }),
        );
    }

    // read who hears of it just before and after the day ends in each zone
    const told = async (at: number) => {
        await fixture.reach(at);
        await fixture.simulation.idle();

        return (await fixture.notices())
            .filter((row) => row.name === "draftUnsent")
            .map((row) => NotificationContent.of(row).line())
            .toSorted();
    };
    const minute = 60_000;
    const auckland = Date.UTC(2026, 8, 28, 11);
    const losAngeles = Date.UTC(2026, 8, 29, 7);
    expect([
        await told(auckland - minute),
        await told(auckland + minute),
        await told(losAngeles - minute),
        await told(losAngeles + minute),
    ]).toEqual([
        [],
        ["carol: Not sent"],
        ["carol: Not sent"],
        ["bob: Not sent", "carol: Not sent"],
    ]);
});

test("tell whoever may write a waiting draft, until one of them did", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // share a draft of alice with bob to edit and carol to view
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    const roles = { bob: Role.EDITOR, carol: Role.VIEWER } as const;
    for (const person of ["bob", "carol"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: draft.reference(scope.spaceId, plan.id),
                role: roles[person],
                subject: fixture.subject(person),
            }),
        );
    }

    // let it wait, then settle it as bob, and read who of them hears of it, beside the space's owner
    const people = new Map(
        (["alice", "bob", "carol"] as const).map((name) => [fixture.subject(name).id, name]),
    );
    const wait = async (person: "alice" | "bob", isWaiting: boolean) => {
        const current = await fixture.call(person, draft.call("get", { ...scope, id: plan.id }));
        await fixture.call(person, draft.call("update", { ...draft.target(current), isWaiting }));
        await fixture.simulation.idle();

        return (await fixture.notices())
            .filter((row) => row.name === "draftWaiting" && people.has(row.recipient.id))
            .map((row) => [
                people.get(row.recipient.id),
                NotificationContent.of(row).line(),
                row.reason,
            ]);
    };
    expect([await wait("alice", true), await wait("bob", false)]).toEqual([
        [["bob", "Plan: Waiting for you", "requested"]],
        [],
    ]);
});

test("tell only who may read the object", async () => {
    // assign an overdue draft of alice to bob, who may not read it
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    const current = await fixture.call("alice", draft.call("get", { ...scope, id: plan.id }));
    await fixture.call(
        "alice",
        draft.call("update", {
            ...draft.target(current),
            assignee: fixture.subject("bob"),
            dueAt: fixture.clock.now() - 1000,
        }),
    );
    const told = async () => {
        await fixture.simulation.idle();

        return (await fixture.noticesOf("bob"))
            .filter((row) => row.name === "draftOverdue")
            .map((row) => NotificationContent.of(row).line());
    };
    const unshared = await told();

    // share it with bob, then unshare it
    const shared = await fixture.call(
        "alice",
        relationship.call("create", {
            object: draft.reference(scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call("alice", draft.call("update", { ...draft.target(current), title: "Trip" }));
    const readable = await told();
    await fixture.call(
        "alice",
        relationship.call("delete", { scope: scope.spaceId, id: shared.id }),
    );
    await fixture.call("alice", draft.call("update", { ...draft.target(current), title: "Plan" }));
    expect([unshared, readable, await told()]).toEqual([[], ["Trip: Overdue"], []]);
});

test("tell an owner while a job fails", async () => {
    // create a job that fails in an hour and ends in two, by its controller alone
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const start = fixture.clock.now();
    const [checkAt, endsAt] = [start + 60 * 60_000, start + 120 * 60_000];
    const input = { ...scope, title: "Backup", checkAt, endsAt };
    await fixture.call("alice", job.call("create", input));
    const told = async () =>
        (await fixture.noticesOf("alice"))
            .filter((row) => row.name === "jobFailed")
            .map((row) => NotificationContent.of(row).line());

    // read before the failure, during it and after the end
    await fixture.reach(checkAt - 60_000);
    const before = await told();
    await fixture.reach(checkAt + 60_000);
    const failed = await told();
    await fixture.reach(endsAt + 60_000);
    expect([before, failed, await told()]).toEqual([[], ["Backup: Failed"], []]);
});
