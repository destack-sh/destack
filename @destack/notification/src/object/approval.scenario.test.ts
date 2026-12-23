import { t } from "@destack/locale";
import { approval, grantRequest, relationship, TITLE_LINE } from "@destack/object";
import { principal, Role, type StepUp } from "@destack/access";
import objectPackage from "@destack/object/package";
import { Scope, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { nth, present } from "@destack/schema";
import { draft } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";
import notificationPackage from "../package.ts";
import { notice } from "./notice.ts";

test("ask for an approval in the inbox, and approve it there", async () => {
    await using fixture = await TestNotification.open();
    await fixture.join("alice");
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
            TITLE_LINE.plain(row.title),
            row.body,
            row.reason,
            row.actions.map((action) => action.title),
        ]),
    ).toEqual([
        [
            fixture.subject("bob"),
            "alice asks you to approve Plan",
            "",
            "requested",
            ["Approve", "Reject"],
        ],
    ]);

    // approve it from the notice, which leaves
    await fixture.call(
        "bob",
        notice.call("act", { ...scope, id: nth(waiting, 0).id, action: "approval.approve" }),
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
    await fixture.join("alice");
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
    const told = async () => (await fixture.notices()).filter((row) => row.name === "approval");
    const first = await ask({
        ...principal.space.reference(Scope.universe.id, scope.spaceId),
        relation: "manage",
    });
    const [seen] = await told();
    const second = await ask(fixture.space.owner.subject, { assurance: 2 });

    // approve the first from its notice, once the second came
    const act = (id: string) =>
        fixture.space
            .person(fixture.space.owner)
            .client(notificationPackage)
            .notice.act({ ...notice.in(scope.spaceId), id, action: "approval.approve" });
    await act(present(seen, "the first notice").id);
    await fixture.simulation.idle();
    const stateOf = async (id: string) => (await owner.approval.get({ ...spaceScope, id })).state;
    const left = await told();
    expect([await stateOf(first), await stateOf(second), left.map((row) => row.thread)]).toEqual([
        "approved",
        "requested",
        [second],
    ]);

    // refuse the second, which asks for a stronger sign-in, and keep asking
    const refused = await refusal(Promise.resolve(act(nth(left, 0).id)));
    await fixture.simulation.idle();
    expect([refused[1], await stateOf(second), (await told()).length]).toEqual([
        "ASSURANCE_UNAUTHENTICATED",
        "requested",
        1,
    ]);
});

test("ask the managers for access, and grant it from the inbox", async () => {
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
        waiting.map((row) => [row.recipient, TITLE_LINE.plain(row.title), row.body, row.host.type]),
    ).toEqual([
        [
            fixture.space.owner.subject,
            "alice asks you to approve Publish the plan",
            `See drafts · Change drafts until ${time} · Until you take it back`,
            grantRequest.name,
        ],
    ]);

    // approve it from the notice, which grants the access
    const { owner } = fixture.space;
    await fixture.space
        .person(owner)
        .client(notificationPackage)
        .notice.act({
            ...notice.in(scope.spaceId),
            id: nth(waiting, 0).id,
            action: "approval.approve",
        });
    await fixture.simulation.idle();
    const { state } = await fixture.space
        .person(owner)
        .client(objectPackage)
        .grantRequest.get({ ...grantRequest.in(scope.spaceId), id: asked.id });
    expect([state, await told()]).toEqual(["approved", []]);
});
