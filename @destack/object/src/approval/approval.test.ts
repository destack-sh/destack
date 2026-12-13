import { AccessContext, Grant } from "@destack/access";
import { eq, Table } from "@destack/db";
import { present, schema } from "@destack/schema";
import { RequestId, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { approval, Approval, ApprovalQuorum } from "../index.ts";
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

test("ask reviewers as one set", async () => {
    // ask the note's reviewers as a set
    const fixture = await openApprovals();
    const id = await fixture.write();
    const scope = fixture.served.scope;
    await fixture.served
        .as(alice)
        .client(objectPackage)
        .relationship.create({
            scope,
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
