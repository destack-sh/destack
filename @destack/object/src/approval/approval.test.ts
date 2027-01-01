import { AccessContext, Caller, Grant } from "@destack/access";
import { eq, Table } from "@destack/db";
import { t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { RequestId, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { approval, Approval, ApprovalQuorum } from "../index.ts";
import { ObjectError } from "../error/index.ts";
import { CallSite } from "../method/index.ts";
import objectPackage from "../package.ts";
import {
    agentOf,
    alice,
    bob,
    carol,
    note,
    openApprovals,
    type TestApproval,
} from "../../tests/fixture/approval.ts";

/** Ask approvers to decide on a note, as alice. */
async function ask(fixture: TestApproval, id: string, approver: Subject): Promise<Approval> {
    const scope = fixture.served.scope;
    const asked = await fixture.served
        .as(alice)
        .client(objectPackage)
        .approval.create({
            scope,
            parent: { packageId: note.package.id, type: note.name, id },
            approver,
        });

    return Table.record(approval.table, asked);
}

/** Read an approval's state. */
async function stateOf(fixture: TestApproval, asked: Approval): Promise<string | undefined> {
    const [row] = await fixture.served.database
        .select()
        .from(approval.table)
        .where(eq(approval.table.id, asked.id));

    return row?.state;
}

test("decide by distinct deciders", () => {
    const id = schema.identifier("approval").parse("approval-01996ab0-0000-7000-8000-000000000001");
    const at = (state: Approval["state"], decider: Subject) => ({
        id,
        state,
        updatedBy: decider,
    });
    const quorum = new ApprovalQuorum(2);

    // count bob once over two approvals, then approve with carol
    expect([
        quorum.decide([at("approved", bob), at("approved", bob)]),
        quorum.decide([at("approved", bob), at("approved", carol)]),
        quorum.decide([at("approved", bob), at("rejected", carol)]),
    ]).toEqual(["requested", "approved", "rejected"]);
});

test("offer no undo of a decision", () => {
    const { approve, reject, request } = approval.methods;

    // an undone decision would ask again for what already runs
    expect([approve, reject, request].map(({ inverse }) => inverse !== undefined)).toEqual([
        false,
        false,
        true,
    ]);
});

test("ask reviewers as one set", async () => {
    // ask the note's reviewers as a set
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    await fixture.served
        .as(alice)
        .client(objectPackage)
        .relationship.create({
            object: note.reference(scope, id),
            relation: "reviewer",
            subject: bob,
        });
    const reviewers = { ...note.reference(scope, id), relation: "reviewer" };
    const asking = await ask(fixture, id, reviewers);

    // refuse carol outside the set, then approve as bob
    const denial = await refusal(fixture.decide(carol, asking, "approve"));
    await fixture.decide(bob, asking, "approve");
    const [decided] = await fixture.served.database
        .select()
        .from(approval.table)
        .where(eq(approval.table.id, asking.id));
    const row = Table.record(approval.table, present(decided, "the approval"));

    // approve it, with bob as the decider
    expect({
        denial,
        state: row.state,
        approver: row.approver,
        decider: Approval.decider(row),
    }).toEqual({
        denial: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'approval.decide' is forbidden: user '${carol.scope}/${carol.id}' cannot decide approval '${asking.scope}/${asking.id}'`,
        ],
        state: "approved",
        approver: reviewers,
        decider: bob,
    });
});

test("refuse agents deciding for delegators", async () => {
    // ask bob, and let his agent approve notes for him
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    const asking = await ask(fixture, id, bob);
    const agent = agentOf(scope);
    const granted = await fixture.grant(bob, agent, [
        { permission: note.permission("read"), scope },
        { permission: note.permission("approve"), scope },
        { permission: approval.permission("decide"), scope },
    ]);
    const acting = AccessContext.of(
        Grant.caller(
            { subject: bob, actors: [agent] },
            [granted],
            fixture.served.store.clock.now(),
        ),
        fixture.served.store.clock.now(),
    );

    // refuse the agent, then approve as bob
    const denial = await refusal(
        fixture.served.store.mutate(acting, {
            id: RequestId.create(fixture.environment),
            calls: [approval.call("approve", approval.target(asking))],
        }),
    );
    await fixture.decide(bob, asking, "approve");
    expect([denial, await stateOf(fixture, asking)]).toEqual([
        [
            "FORBIDDEN",
            "DECIDER_DENIED",
            "approval decision is forbidden: an approval is decided by its approver, acting directly",
        ],
        "approved",
    ]);
});

test("decide through an allowed installation", async () => {
    // allow the agents of a list, and grant one bob's approvals
    const deciders = new Set<string>();
    const fixture = await openApprovals({
        canApprove: async ({ actors }) => actors.some(({ id }) => deciders.has(id)),
    });
    const scope = fixture.served.scope;
    const agent = agentOf(scope);
    const { clock } = fixture.served.store;
    const granted = await fixture.grant(bob, agent, [
        { permission: note.permission("read"), scope },
        { permission: note.permission("approve"), scope },
        { permission: approval.permission("read"), scope },
        { permission: approval.permission("decide"), scope },
    ]);

    // review and approve a new approval, answering the state after it
    const decide = async (caller: AccessContext) => {
        const asking = await ask(fixture, await fixture.write(), bob);
        const review = await fixture.served.store.query(
            caller,
            approval.call("review", approval.target(asking)),
            CallSite.client,
        );
        await fixture.served.store
            .mutate(caller, {
                id: RequestId.create(fixture.environment),
                calls: [approval.call("approve", approval.target(asking))],
            })
            .catch((error: unknown) => {
                if (!ObjectError.is(error, "DECIDER_DENIED")) {
                    throw error;
                }
            });

        return [review.isDecider, await stateOf(fixture, asking)];
    };

    // call from a request of the agent, and as callers without a request or a grant
    const now = clock.now();
    const credential = {
        kind: "installation",
        id: "session",
        audience: objectPackage.id,
        scope,
        verifiedAt: now,
        expiresAt: now + 60 * 60_000,
    };
    const step = AccessContext.of(
        Grant.caller({ subject: bob, actors: [agent] }, [granted], now),
        now,
    );
    const request = { ...step, credential };
    const ungranted = {
        ...AccessContext.of({ ...Caller.of(bob), actors: [agent] }, now),
        credential,
    };
    const unlisted = await decide(request);
    deciders.add(agent.id);
    expect({
        unlisted,
        request: await decide(request),
        step: await decide(step),
        ungranted: await decide(ungranted),
    }).toEqual({
        unlisted: [false, "requested"],
        request: [true, "approved"],
        step: [false, "requested"],
        ungranted: [false, "requested"],
    });
});

test("decide one approval through a limited token", async () => {
    // ask bob on two notes, and limit him to approving the first
    const fixture = await openApprovals();
    const scope = fixture.served.scope;
    const first = await ask(fixture, await fixture.write(), bob);
    const second = await ask(fixture, await fixture.write(), bob);
    const now = fixture.served.store.clock.now();
    const limited = (method: string, until = now + 60_000) =>
        AccessContext.of(
            {
                ...Caller.of(bob),
                permissions: [
                    {
                        permission: approval.permission("decide"),
                        scope,
                        objectId: first.id,
                        method,
                        until,
                    },
                ],
            },
            now,
        );
    const call = async (caller: AccessContext, method: "approve" | "comment", target: Approval) =>
        fixture.served.store.mutate(caller, {
            id: RequestId.create(fixture.environment),
            calls: [
                method === "approve"
                    ? approval.call("approve", approval.target(target))
                    : approval.call("comment", { ...approval.target(target), comment: "yes" }),
            ],
        });

    // approve the first alone, by the listed method, before the token lapses
    const refusals = {
        other: await refusal(call(limited("approve"), "approve", second)),
        method: await refusal(call(limited("approve"), "comment", first)),
        late: await refusal(call(limited("approve", now), "approve", first)),
        note: await refusal(
            fixture.served.store.mutate(limited("approve"), {
                id: RequestId.create(fixture.environment),
                calls: [note.call("create", { scope, title: "Another" })],
            }),
        ),
    };
    await call(limited("approve"), "approve", first);

    expect({
        ...refusals,
        states: [await stateOf(fixture, first), await stateOf(fixture, second)],
    }).toEqual({
        other: ["NOT_FOUND", "OBJECT_NOT_FOUND", `approval '${second.id}' not found`],
        method: [
            "FORBIDDEN",
            "GRANT_REFUSES_METHOD_DENIED",
            `'approval.comment' in '${scope}' is forbidden: outside the caller's permissions`,
        ],
        late: [
            "FORBIDDEN",
            "GRANT_REFUSES_METHOD_DENIED",
            `'approval.approve' in '${scope}' is forbidden: outside the caller's permissions`,
        ],
        note: [
            "FORBIDDEN",
            "GRANT_REFUSES_METHOD_DENIED",
            `'note.create' in '${scope}' is forbidden: outside the caller's permissions`,
        ],
        states: ["approved", "requested"],
    });
});

test("review what an approval asks", async () => {
    // ask bob on alice's note, and the space's managers to let carol publish it for a minute
    const fixture = await openApprovals();
    const { store, scope } = fixture.served;
    const object = note.reference(scope, await fixture.write());
    const direct = await ask(fixture, object.id, bob);
    const { scope: _scope, ...parent } = object;
    const until = store.clock.now() + 60_000;
    const request = await fixture.served
        .as(carol)
        .client(objectPackage)
        .grantRequest.create({
            scope,
            parent,
            delegate: carol,
            permissions: [
                { permission: note.permission("publish"), scope, objectId: object.id, until },
            ],
            reason: t`Publish the plan`,
        });
    const findAsked = async () =>
        (await fixture.served.database.select().from(approval.table)).find(
            (row) => Table.record(approval.table, row).parent.id === request.id,
        );
    await fixture.when(async () => (await findAsked()) !== undefined);
    const { id } = present(await findAsked(), "the managers' approval");

    // review the first as bob and as alice, who may not decide it, and the second as alice by a token for it
    const review = (caller: Caller, of: string) =>
        store.query(
            AccessContext.of(caller, store.clock.now()),
            approval.call("review", { scope, id: approval.identifier(of) }),
        );
    const permissions = [
        { permission: approval.permission("read"), scope, objectId: id, method: "review" },
        { permission: approval.permission("decide"), scope, objectId: id, method: "approve" },
    ];
    const titled = { reference: object, title: "Plan" };
    const ofNote = {
        state: "requested",
        isAct: false,
        title: "Plan",
        object: titled,
        requester: { subject: alice, title: "Alice" },
        access: [],
    };
    expect([
        await review(Caller.of(bob), direct.id),
        await review(Caller.of(alice), direct.id),
        await review({ ...Caller.of(alice), permissions }, id),
    ]).toEqual([
        { ...ofNote, isDecider: true },
        { ...ofNote, isDecider: false },
        {
            state: "requested",
            isDecider: true,
            isAct: false,
            title: t`Publish the plan`,
            object: titled,
            requester: { subject: carol, title: "Carol" },
            access: [
                {
                    title: { ...note.title, values: { count: 2 } },
                    actions: ["publish"],
                    asks: [],
                    limits: [t.context("label")`One item`],
                    until,
                },
            ],
        },
    ]);
});

test("refuse every method a limited person does not list", async () => {
    // ask bob, and limit him to approving and rejecting that approval
    const fixture = await openApprovals();
    const { store, scope } = fixture.served;
    const target = note.reference(scope, await fixture.write());
    const asked = await ask(fixture, target.id, bob);
    const permissions = ["approve", "reject"].map((method) => ({
        permission: approval.permission("decide"),
        scope,
        objectId: asked.id,
        method,
    }));
    const limited = AccessContext.of({ ...Caller.of(bob), permissions }, store.clock.now());

    // call each declared method on it or on the note, as a writer, keeping those the limit lets through
    const outcomes: unknown[] = [];
    for (const object of store.objects) {
        for (const [method, { mutates, locate }] of Object.entries(object.methods)) {
            const call = {
                type: object.typeReference,
                method,
                input: locate === undefined ? { scope, id: asked.id } : { object: target },
                release: object.package.version,
                edition: object.inputEdition(method),
            };
            const id = RequestId.create(fixture.environment);
            const outcome = await refusal(
                mutates
                    ? store.mutate(limited, { id, calls: [call] }, { writerId: "tab-1" })
                    : store.query(limited, call),
            );
            if (outcome === "done" || outcome[1] !== "GRANT_REFUSES_METHOD_DENIED") {
                outcomes.push([`${object.name}.${method}`, outcome]);
            }
        }
    }

    // let through the listed ones alone, the last rejecting it
    expect([outcomes, await stateOf(fixture, asked)]).toEqual([
        [
            ["approval.approve", "done"],
            ["approval.reject", "done"],
        ],
        "rejected",
    ]);
});
