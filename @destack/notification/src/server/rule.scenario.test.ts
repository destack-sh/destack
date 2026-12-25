import { relationship } from "@destack/object";
import { Role } from "@destack/access";
import { expect, test } from "@destack/test";
import { subscription } from "../object/index.ts";
import { draft, folder } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("notify from rules over revisions", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // create a folder and a draft in it as alice, shared with bob and carol
    const plans = await fixture.call("alice", folder.call("create", { ...scope, title: "Plans" }));
    const folderParent = { ...folder.reference(scope.spaceId, plans.id) };
    const plan = await fixture.call(
        "alice",
        draft.call("create", { ...scope, title: "Plan", folder: folderParent }),
    );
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
    await fixture.simulation.idle();

    // change the draft as a person
    const change = async (
        person: "alice" | "bob",
        fields: {
            readonly assignee?: ReturnType<typeof fixture.subject>;
            readonly status?: "open" | "done";
        },
    ) => {
        const current = await fixture.call(person, draft.call("get", { ...scope, id: plan.id }));
        await fixture.call(person, draft.call("update", { ...draft.target(current), ...fields }));
        await fixture.simulation.idle();
    };
    const notices = async () =>
        (await fixture.notices())
            .map((row) => [row.recipient.id, row.name, row.reason])
            .toSorted((left, right) => left.join(" ").localeCompare(right.join(" ")));
    const alice = fixture.subject("alice").id;
    const bob = fixture.subject("bob").id;
    const carol = fixture.subject("carol").id;

    // assign bob: he hears it straight, subscribed as assigned
    await change("alice", { assignee: fixture.subject("bob") });
    const assigned = await notices();

    // bob completes it: alice, the participating author, hears it, bob does not
    await fixture.wait(2);
    await change("bob", { status: "done" });
    const done = await notices();

    // bob opens it again in the same session: the done notice leaves
    await change("bob", { status: "open" });
    const reopened = await notices();
    // expect bob's and carol's share notices
    const shared = [
        [bob, "share", "share"],
        [carol, "share", "share"],
    ];
    expect([assigned, done, reopened]).toEqual([
        [[bob, "draftAssigned", "assigned"], ...shared],
        [[alice, "draftDone", "author"], [bob, "draftAssigned", "assigned"], ...shared],
        [[bob, "draftAssigned", "assigned"], ...shared],
    ]);

    // notify carol of new drafts in a folder she follows
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: folder.reference(scope.spaceId, plans.id),
            role: Role.EDITOR,
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.call(
        "carol",
        subscription.call("create", { ...scope, parent: folderParent, level: "all" }),
    );
    await fixture.wait(2);
    const memo = await fixture.call(
        "alice",
        draft.call("create", { ...scope, title: "Memo", folder: folderParent }),
    );
    await fixture.simulation.idle();
    const created = (await notices()).filter(([recipient]) => recipient === carol);

    // skip carol once she ignores the plan
    await fixture.call(
        "carol",
        subscription.call("create", {
            ...scope,
            parent: draft.reference(scope.spaceId, plan.id),
            level: "ignored",
        }),
    );
    await fixture.wait(2);
    await change("bob", { status: "done" });
    const ignored = (await notices()).filter(([recipient]) => recipient === carol);
    // expect carol's two share notices
    const told = [
        [carol, "draftCreated", "subscribed"],
        [carol, "share", "share"],
        [carol, "share", "share"],
    ];
    expect([memo.title, created, ignored]).toEqual(["Memo", told, told]);
});

test("tell of a folder's shares only whoever may share it", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // follow a folder as a manager and as a viewer
    const { id } = await fixture.call("alice", folder.call("create", { ...scope, title: "Plans" }));
    const object = folder.reference(scope.spaceId, id);
    const share = (person: "carol" | "dave") =>
        fixture.call(
            "alice",
            relationship.call("create", {
                object,
                role: Role.VIEWER,
                subject: fixture.subject(person),
            }),
        );
    await fixture.space.role(
        "folder-manager",
        [folder.permission("read"), folder.permission("manage")],
        [fixture.subject("bob")],
    );
    await share("carol");
    for (const person of ["bob", "carol"] as const) {
        await fixture.call(
            person,
            subscription.call("create", { ...scope, parent: object, level: "all" }),
        );
    }
    await fixture.simulation.idle();
    await fixture.wait(2);

    // share it with a third person
    await share("dave");
    await fixture.simulation.idle();

    // expect the share's line for the manager alone
    const told = async (person: "bob" | "carol" | "dave") =>
        (await fixture.noticesOf(person)).map((row) => [row.name, row.body]);
    expect({
        bob: await told("bob"),
        carol: await told("carol"),
        dave: await told("dave"),
    }).toEqual({
        bob: [["folderChanged", "Shared with dave as viewer"]],
        carol: [["share", "You can view"]],
        dave: [["share", "You can view"]],
    });
});
