import { t } from "@destack/locale";
import { approval, grantRequest, relationship } from "@destack/object";
import { eq } from "@destack/db";
import { installation } from "@destack/installation/object";
import { principal, Role, type StepUp } from "@destack/access";
import objectPackage from "@destack/object/package";
import { Scope, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { NotificationContent } from "../notification/content.ts";
import { Digest, nth, present } from "@destack/schema";
import { draft } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";

test("ask for an approval in the inbox until it is approved", async () => {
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

    // ask bob alone for his approval
    const { scope: _scope, ...parent } = draft.reference(scope.spaceId, plan.id);
    const asked = await fixture.call(
        "alice",
        approval.call("create", {
            ...approval.in(scope.spaceId),
            parent,
            approver: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();
    const told = async () => (await fixture.notices()).filter((row) => row.name === "approval");
    const waiting = await told();
    expect(
        waiting.map((row) => [
            row.recipient,
            NotificationContent.of(row).line(),
            row.body,
            row.reason,
            row.actions.map((action) => action.title),
        ]),
    ).toEqual([[fixture.subject("bob"), "Plan: alice needs your approval", "", "requested", []]]);

    // approve it, which withdraws the notice
    await fixture.call(
        "bob",
        approval.call("approve", { ...approval.in(scope.spaceId), id: asked.id }),
    );
    await fixture.simulation.idle();
    const decided = await fixture.call(
        "bob",
        approval.call("get", { ...approval.in(scope.spaceId), id: asked.id }),
    );
    expect([decided.state, await told()]).toEqual(["approved", []]);
});

test("let only the asked decide, a manager for the managers", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const spaceScope = approval.in(scope.spaceId);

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

    // ask bob, and the managers of the space
    const { scope: _scope, ...parent } = draft.reference(scope.spaceId, plan.id);
    const ask = (approver: Subject) =>
        fixture.call("alice", approval.call("create", { ...spaceScope, parent, approver }));
    const ofBob = await ask(fixture.subject("bob"));
    const ofManagers = await ask({
        ...principal.space.reference(Scope.universe.id, scope.spaceId),
        relation: "manage",
    });

    // read who hears of which
    await fixture.simulation.idle();
    const told = (await fixture.notices())
        .filter((row) => row.name === "approval")
        .map((row) => row.recipient.id)
        .toSorted();

    // refuse the owner in place of bob, and carol in place of either
    const owner = fixture.space.person(fixture.space.owner).client(objectPackage);
    const refused = [
        await refusal(Promise.resolve(owner.approval.approve({ ...spaceScope, id: ofBob.id }))),
        await refusal(
            fixture.call("carol", approval.call("approve", { ...spaceScope, id: ofBob.id })),
        ),
        await refusal(
            fixture.call("carol", approval.call("approve", { ...spaceScope, id: ofManagers.id })),
        ),
    ];

    // approve as a manager
    const approved = await owner.approval.approve({ ...spaceScope, id: ofManagers.id });
    expect({
        told,
        refused: refused.map(([, reason]) => reason),
        approved: [approved.state, approved.updatedBy?.id],
    }).toEqual({
        told: [fixture.subject("bob").id, fixture.space.owner.id].toSorted(),
        refused: ["PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED"],
        approved: ["approved", fixture.space.owner.id],
    });
});

test("approve the one asked, not one that came since", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const spaceScope = approval.in(scope.spaceId);

    // ask the managers twice of a draft: as the space's managers, then the owner by name
    const plan = await fixture.call("alice", draft.call("create", { ...scope, title: "Plan" }));
    const { scope: _scope, ...parent } = draft.reference(scope.spaceId, plan.id);
    const owner = fixture.space.person(fixture.space.owner).client(objectPackage);
    const ask = async (approver: Subject, stepUp?: StepUp) => {
        const asked = await fixture.call(
            "alice",
            approval.call("create", {
                ...spaceScope,
                parent,
                approver,
                ...(stepUp === undefined ? {} : { stepUp }),
            }),
        );
        await fixture.simulation.idle();

        return asked.id;
    };
    const told = async () =>
        (await fixture.notices()).filter((row) => row.name === "approval").map((row) => row.thread);
    const first = await ask({
        ...principal.space.reference(Scope.universe.id, scope.spaceId),
        relation: "manage",
    });
    const second = await ask(fixture.space.owner.subject, { assurance: 2, maxAge: 60_000 });
    const waiting = await told();

    // approve the first, once the second came
    const approve = (id: string) => owner.approval.approve({ ...spaceScope, id });
    await approve(first);
    await fixture.simulation.idle();
    const stateOf = async (id: string) => (await owner.approval.get({ ...spaceScope, id })).state;
    expect([waiting.toSorted(), await stateOf(first), await stateOf(second), await told()]).toEqual(
        [[first, second].toSorted(), "approved", "requested", [second]],
    );

    // refuse the second on an old sign-in, as it asks for a recent one, and keep asking
    await fixture.simulation.jump(fixture.simulation.clock.now() + 2 * 60_000);
    const refused = await refusal(Promise.resolve(approve(second)));
    await fixture.simulation.idle();
    expect([refused[1], await stateOf(second), await told()]).toEqual([
        "ASSURANCE_UNAUTHENTICATED",
        "requested",
        [second],
    ]);
});

test("ask the managers for access, and grant it once approved", async () => {
    // ask to edit the space's drafts as alice, whose role may ask
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const until = Date.UTC(2026, 9, 1, 12, 0);
    const asking = [grantRequest.permission("open"), draft.permission("read")];
    await fixture.space.role("asker", asking, [fixture.subject("alice")]);
    const asked = await fixture.space
        .person(fixture.people.alice)
        .client(objectPackage)
        .grantRequest.create({
            ...grantRequest.in(scope.spaceId),
            delegate: fixture.subject("alice"),
            permissions: [
                { permission: draft.permission("read"), scope: scope.spaceId },
                {
                    permission: draft.permission("write"),
                    scope: scope.spaceId,
                    until,
                },
            ],
            reason: t`Publish the plan`,
        });
    await fixture.simulation.idle();

    // tell the owner who asks, and for what, with the time as the platform writes it
    const time = new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
    }).format(until);
    const told = async () => (await fixture.notices()).filter((row) => row.name === "approval");
    const waiting = await told();
    expect(
        waiting.map((row) => [
            row.recipient,
            NotificationContent.of(row).line(),
            row.body,
            row.host.type,
        ]),
    ).toEqual([
        [
            fixture.space.owner.subject,
            "Publish the plan: alice needs your approval",
            `Drafts: Can view · Drafts: Can edit (Until ${time}) · Until you remove it`,
            grantRequest.name,
        ],
    ]);

    // approve it, which grants the access
    const { owner } = fixture.space;
    const { thread } = nth(waiting, 0);
    await fixture.space
        .person(owner)
        .client(objectPackage)
        .approval.approve({ ...approval.in(scope.spaceId), id: thread });
    await fixture.simulation.idle();
    const { state } = await fixture.space
        .person(owner)
        .client(objectPackage)
        .grantRequest.get({ ...grantRequest.in(scope.spaceId), id: asked.id });
    expect([state, await told()]).toEqual(["approved", []]);
});

test("say what an update changes, for the plan it asks for", async () => {
    // find an installed app, which asks for its own updates
    await using fixture = await TestNotification.open();
    const { scope, space } = fixture;
    const [installed] = await space.database.select().from(installation.table);
    const { id } = present(installed, "an installed app");
    const app = principal.installation.reference(scope.spaceId, id);
    const asked = Digest.parse("a".repeat(64));
    const other = Digest.parse("b".repeat(64));

    // store what the plan changes, as the machine does
    await space.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({
                rollout: asked,
                changes: { access: [], deletions: [{ title: "notes", isPartial: false }] },
            })
            .where(eq(installation.table.id, id));
    });

    // ask for that plan, then for another
    for (const rollout of [asked, other]) {
        await space
            .as(app)
            .client(objectPackage)
            .grantRequest.create({
                ...grantRequest.in(scope.spaceId),
                parent: { ...installation.typeReference, id },
                delegate: app,
                permissions: [
                    {
                        permission: installation.permission("apply"),
                        scope: scope.spaceId,
                        objectId: id,
                        where: { rollout },
                    },
                ],
                reason: t`Update Notes`,
            });
        await fixture.simulation.idle();
    }

    // expect the changes of the plan that the installation has, and none of the other
    const told = (await fixture.notices()).filter((row) => row.name === "approval");
    expect(told.map((row) => [NotificationContent.of(row).line(), row.body])).toEqual([
        ["Update Notes: Needs your approval", "Deletes notes"],
        ["Update Notes: Needs your approval", ""],
    ]);
});
