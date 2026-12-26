import { AccessContext, Caller, type GrantPermission, principal } from "@destack/access";
import { Table } from "@destack/db";
import { t } from "@destack/locale";
import { canonicalize, present } from "@destack/schema";
import { RequestId, Scope, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { approval, type Approval, grantRequest, role } from "../index.ts";
import objectPackage from "../package.ts";
import type { TestObjectStore } from "../test/index.ts";
import {
    agentOf,
    alice,
    bob,
    carol,
    note,
    notesPackage,
    openApprovals,
    type TestApproval,
} from "../../tests/fixture/approval.ts";

/** Open a grant request as a caller. */
async function ask(
    store: TestObjectStore,
    scope: string,
    caller: AccessContext,
    input: {
        readonly permissions: readonly GrantPermission[];
        readonly stepUp?: { readonly assurance: number; readonly maxAge: number };
        readonly parent?: string;
    },
): Promise<string> {
    const delegate = caller.actors.at(-1) ?? caller.subject;
    const [opened] = await store.store.mutate(caller, {
        id: RequestId.create(store.environment),
        calls: [
            grantRequest.call("create", {
                ...grantRequest.in(scope),
                ...(input.parent === undefined
                    ? {}
                    : {
                          parent: { packageId: note.package.id, type: note.name, id: input.parent },
                      }),
                delegate,
                permissions: [...input.permissions],
                reason: t`Publish the plan`,
                ...(input.stepUp === undefined ? {} : { stepUp: input.stepUp }),
            }),
        ],
    });

    return present(opened, "the grant request").id;
}

/** Run the world until a request asks an approver. */
async function approvalOf(
    fixture: TestApproval,
    store: TestObjectStore,
    request: string,
    approver: Subject,
): Promise<Approval> {
    const find = async () =>
        (await store.database.select().from(approval.table))
            .map((row) => Table.record(approval.table, row))
            .find((row) => row.parent.id === request && row.approver.id === approver.id);
    await fixture.when(async () => (await find()) !== undefined);

    return present(await find(), `the approval ${approver.id} was asked for`);
}

/** Run the world until a request is decided. */
async function stateOf(
    fixture: TestApproval,
    store: TestObjectStore,
    request: string,
): Promise<string> {
    const find = async () =>
        (await store.database.select().from(grantRequest.table)).find(
            (row) => row.id === request && row.state !== "open",
        );
    await fixture.when(async () => (await find()) !== undefined);

    return present(await find(), `the decided request ${request}`).state;
}

/** Read the note's title. */
async function title(fixture: TestApproval): Promise<string | undefined> {
    const [row] = await fixture.served.database.select().from(note.table);

    return row?.title;
}

/** Call as a context in the space. */
function call(fixture: TestApproval, caller: AccessContext, entry: ReturnType<typeof note.call>) {
    return fixture.served.store.mutate(caller, {
        id: RequestId.create(fixture.environment),
        calls: [entry],
    });
}

/** Run the world until the space follows an approved entry of the grant, which has no end. */
async function follow(
    fixture: TestApproval,
    delegator: Subject,
    delegate: Subject,
    approved: GrantPermission,
) {
    await fixture.when(async () =>
        (await fixture.acting(delegator, delegate)).permissions.some(
            ({ assurance: _assurance, ...entry }) => canonicalize(entry) === canonicalize(approved),
        ),
    );
}

test("grant an agent's ask once approved", async () => {
    // let alice's agent publish on approval
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const agent = agentOf(scope);
    const publish = { permission: note.permission("publish"), scope, objectId: id };
    await fixture.grant(alice, agent, [
        { permission: note.permission("read"), scope },
        { ...publish, mode: "approval" as const },
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);

    // publish as the agent, refused, then ask alice and approve
    const publishing = note.call("publish", { scope, id, title: "Final" });
    const denial = await refusal(call(fixture, await fixture.acting(alice, agent), publishing));
    const request = await ask(fixture.universal, alice.id, await fixture.acting(alice, agent), {
        permissions: [publish],
    });
    await fixture.decide(
        alice,
        await approvalOf(fixture, fixture.universal, request, alice),
        "approve",
    );
    const state = await stateOf(fixture, fixture.universal, request);

    // publish through the approved grant
    await follow(fixture, alice, agent, publish);
    await call(fixture, await fixture.acting(alice, agent), publishing);
    expect([denial, state, await title(fixture)]).toEqual([
        [
            "FORBIDDEN",
            "APPROVAL_DENIED",
            `'publish' on note '${id}' is forbidden: needs the approval of the grant's delegator`,
        ],
        "approved",
        "Final",
    ]);
});

test("grant a rejected request once approved", async () => {
    // reject what alice's agent asks
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const agent = agentOf(scope);
    await fixture.grant(alice, agent, [
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);
    const publish = { permission: note.permission("publish"), scope, objectId: id };
    const request = await ask(fixture.universal, alice.id, await fixture.acting(alice, agent), {
        permissions: [publish],
    });
    const asked = await approvalOf(fixture, fixture.universal, request, alice);
    await fixture.decide(alice, asked, "reject");
    const rejected = await stateOf(fixture, fixture.universal, request);

    // approve it after all, which grants the permission
    await fixture.decide(alice, asked, "approve");
    await follow(fixture, alice, agent, publish);
    const approved = await stateOf(fixture, fixture.universal, request);
    expect([rejected, approved]).toEqual(["rejected", "approved"]);
});

test("withdraw a request before decision", async () => {
    // approve after a withdraw
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const agent = agentOf(scope);
    await fixture.grant(alice, agent, [
        { permission: grantRequest.permission("open"), scope: alice.id },
        { permission: grantRequest.permission("withdraw"), scope: alice.id },
    ]);
    const acting = await fixture.acting(alice, agent);
    const request = await ask(fixture.universal, alice.id, acting, {
        permissions: [{ permission: note.permission("publish"), scope, objectId: id }],
    });
    const pending = await approvalOf(fixture, fixture.universal, request, alice);
    await fixture.universal.store.mutate(acting, {
        id: RequestId.create(fixture.environment),
        calls: [grantRequest.call("withdraw", { scope: alice.id, id: request })],
    });
    const late = await refusal(fixture.decide(alice, pending, "approve"));

    // expect the approval refused
    const after = await fixture.acting(alice, agent);
    expect([await stateOf(fixture, fixture.universal, request), late, after.permissions]).toEqual([
        "withdrawn",
        [
            "PRECONDITION_FAILED",
            "TRANSITION_BLOCKED",
            "cannot 'approve' approval: 'state' is 'withdrawn'",
        ],
        [
            { permission: grantRequest.permission("open"), scope: alice.id },
            { permission: grantRequest.permission("withdraw"), scope: alice.id },
        ],
    ]);
});

test("grant at the approvers' sign-in", async () => {
    // let alice's agent archive, which needs her recent sign-in
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const agent = agentOf(scope);
    const archive = { permission: note.permission("archive"), scope, objectId: id };
    await fixture.grant(alice, agent, [
        { permission: note.permission("archive"), scope },
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);

    // archive as the agent, refused, then ask alice to sign in again
    const archiving = note.call("archive", { scope, id });
    const denial = await refusal(call(fixture, await fixture.acting(alice, agent), archiving));
    const request = await ask(fixture.universal, alice.id, await fixture.acting(alice, agent), {
        permissions: [archive],
        stepUp: { assurance: 2, maxAge: 15 * 60_000 },
    });
    const asking = await approvalOf(fixture, fixture.universal, request, alice);

    // approve as alice signed in with one factor, refused, then with two
    const signedIn = (level: number) => {
        const at = fixture.universal.store.clock.now();
        const credential = {
            kind: "session",
            id: "session-alice",
            audience: objectPackage.id,
            verifiedAt: at,
            expiresAt: at + 60_000,
            assurance: { level, authenticatedAt: at },
        };

        return AccessContext.of(Caller.of(alice), at, { credential });
    };
    const approve = (level: number) =>
        fixture.universal.store.mutate(signedIn(level), {
            id: RequestId.create(fixture.environment),
            calls: [approval.call("approve", approval.target(asking))],
        });
    const weak = await refusal(approve(1));
    await approve(2);
    const state = await stateOf(fixture, fixture.universal, request);

    // archive through the grant with her sign-in
    await follow(fixture, alice, agent, archive);
    await call(fixture, await fixture.acting(alice, agent), archiving);
    const lowAssurance = [
        "UNAUTHORIZED",
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authentication assurance is too low",
    ];
    expect([denial, weak, state, await title(fixture)]).toEqual([
        lowAssurance,
        lowAssurance,
        "approved",
        "Archived",
    ]);
});

test("activate a role once a manager approves", async () => {
    // let bob publish through a role after one approval
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const access = fixture.served.as(alice).client(objectPackage);
    const reviewer = await access.role.create({
        scope,
        name: "reviewer",
        description: "Publishes notes once a manager approves",
        permissions: [{ ...note.permission("publish"), mode: "approval" }],
    });
    await fixture.bind(id, role.reference(reviewer.scope, reviewer.id), bob);

    // publish as bob, refused, then ask the space
    const publishing = () =>
        fixture.served.as(bob).client(notesPackage).note.publish({ scope, id, title: "Final" });
    const denial = await refusal(publishing());
    const asBob = AccessContext.of(Caller.of(bob), fixture.served.store.clock.now());
    const request = await ask(fixture.served, scope, asBob, {
        permissions: [{ permission: note.permission("publish"), scope, objectId: id }],
        parent: id,
    });

    // approve as alice, a manager, then publish as bob acting for the space
    const space = principal.space.reference(Scope.universe.id, scope);
    const managers = { ...space, relation: "manage" };
    const asked = await approvalOf(fixture, fixture.served, request, managers);
    await fixture.decide(alice, asked, "approve");
    const state = await stateOf(fixture, fixture.served, request);
    await call(
        fixture,
        await fixture.acting(space, bob),
        note.call("publish", { scope, id, title: "Final" }),
    );
    expect([denial, asked.approver, state, await title(fixture)]).toEqual([
        [
            "FORBIDDEN",
            "APPROVAL_DENIED",
            `'publish' on note '${id}' is forbidden: needs the scope's approval`,
        ],
        managers,
        "approved",
        "Final",
    ]);
});

test("refuse invalid grant requests", async () => {
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const permissions = [{ permission: note.permission("publish"), scope, objectId: id }];
    const now = fixture.served.store.clock.now();
    const asBob = AccessContext.of(Caller.of(bob), now);
    expect(
        await Promise.all([
            refusal(
                fixture.served.store.mutate(asBob, {
                    id: RequestId.create(fixture.environment),
                    calls: [
                        grantRequest.call("create", {
                            ...grantRequest.in(scope),
                            parent: { packageId: note.package.id, type: note.name, id },
                            delegate: carol,
                            permissions,
                            reason: t`Publish the plan`,
                        }),
                    ],
                }),
            ),
            refusal(ask(fixture.universal, bob.id, asBob, { permissions })),
        ]),
    ).toEqual([
        [
            "BAD_REQUEST",
            "DELEGATE_INVALID",
            "grant request is invalid: a delegate asks only for itself",
        ],
        [
            "BAD_REQUEST",
            "SELF_APPROVAL_INVALID",
            "approval is invalid: a delegate cannot approve its own grant request",
        ],
    ]);
});
