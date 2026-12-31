import { Table } from "@destack/db";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { AccessContext, Caller, principal } from "@destack/access";
import objectPackage from "@destack/object/package";
import { expect, single, test } from "@destack/test";
import { type Approval, approval, grantRequest, role } from "@destack/object";
import { defineWorkflow } from "@destack/workflow";
import {
    actor,
    alice,
    bob,
    note,
    notesPackage,
    openWorkflow,
    type TestWorkflow,
} from "./fixture/workflow.ts";
import { NOTES } from "./fixture/package.ts";
import { TEST_START } from "@destack/object/test";
import { t } from "@destack/locale";

/** A minute, in milliseconds. */
const MINUTE = 60_000;

/** The input of a review: the note it asks about. */
const ReviewInput = schema.object({ id: schema.string() });

/** Ask bob and alice to approve a note, both approvals needed, waiting an hour at most. */
const review = defineWorkflow(
    {
        name: "review",
        title: t`Review`,
        input: ReviewInput,
        output: schema.enum(["requested", "approved", "rejected"]),
        waits: [approval],
    },
    NOTES,
);

/** Serve the review workflow and write the note it asks about. */
async function openReview(): Promise<{
    readonly fixture: TestWorkflow;
    readonly id: string;
    readonly decide: (approver: "alice" | "bob", decision: "approve" | "reject") => Promise<void>;
}> {
    // review a note as its two approvers' run
    const fixture: TestWorkflow = await openWorkflow(review, async (step, input, context) =>
        step.approve(
            "review",
            { packageId: note.package.id, type: note.name, scope: context.scope, id: input.id },
            { approvers: [bob, alice], count: 2, timeout: { hours: 1 } },
        ),
    );
    const { id } = await fixture.served.as(alice).client(notesPackage).note.create({
        spaceId: fixture.served.scope,
        title: "Plan",
    });

    // decide as an approver on their approval of the note
    const decide = async (approver: "alice" | "bob", decision: "approve" | "reject") => {
        const rows = await fixture.served.database
            .select()
            .from(approval.table)
            .then((found) => found.map((row) => Table.record(approval.table, row)));
        const subject = approver === "alice" ? alice : bob;
        const mine = rows.find((row) => row.approver.id === subject.id);
        if (mine === undefined) {
            throw new TypeError(`'${approver}' was not asked`);
        }
        await decideApproval(fixture, subject, mine, decision);
    };

    return { fixture, id, decide };
}

test("approve on both approvals", async () => {
    // start a review, and let bob then alice approve
    const { fixture, id, decide } = await openReview();
    await fixture.start(() => review.start({ id }, actor()));
    await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    await decide("bob", "approve");
    const waiting = await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    await decide("alice", "approve");
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    expect([waiting[0]?.["state"], run?.["output"]]).toEqual(["waiting", "approved"]);
});

test("reject on one rejection", async () => {
    // reject the first review as bob
    const { fixture, id, decide } = await openReview();
    await fixture.start(() => review.start({ id }, actor()));
    await fixture.waitUntil((rows) => rows[0]?.["state"] === "waiting");
    await decide("alice", "approve");
    await decide("bob", "reject");
    const [first] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // start a second review, which asks both approvers again
    await fixture.start(() => review.start({ id }, actor()));
    await fixture.waitUntil(
        (rows) => rows.length === 2 && rows.some((row) => row["state"] === "waiting"),
    );
    const states = (
        await fixture.served.database
            .select()
            .from(approval.table)
            .then((found) => found.map((row) => Table.record(approval.table, row)))
    ).map((row) => row.state);
    expect([first?.["output"], states]).toEqual(["rejected", ["requested", "requested"]]);
});

test("expire undecided reviews", async () => {
    // start a review and let its hour pass
    const { fixture, id } = await openReview();
    await fixture.start(() => review.start({ id }, actor()));
    await fixture.simulation.jump(TEST_START + 60 * MINUTE);
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");
    expect(run?.["output"]).toBe("requested");
});

test("fail a review of a note in the trash", async () => {
    // move the note to the trash before the review starts
    const { fixture, id } = await openReview();
    const { note: notes } = fixture.served.as(alice).client(notesPackage);
    await notes.delete({ spaceId: fixture.served.scope, id });
    await fixture.start(() => review.start({ id }, actor()));

    // expect the reason on the run after one attempt, and nobody asked
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "failed");
    expect({
        failure: run?.["failure"],
        attempts: run?.["attempts"],
        approvals: await approvalsOf(fixture.served),
    }).toEqual({
        failure: {
            domain: "@destack/object",
            code: "PRECONDITION_FAILED",
            reason: "OBJECT_BLOCKED",
            message: `cannot add to note '${id}': in the trash`,
        },
        attempts: 0,
        approvals: [],
    });
});

/** Decide an approval as its approver through the package's client. */
async function decideApproval(
    fixture: TestWorkflow,
    approver: typeof alice,
    ask: Approval,
    decision: "approve" | "reject",
): Promise<void> {
    const store = ask.scope === fixture.served.scope ? fixture.served : fixture.universal;
    const approvals = store.as(approver).client(objectPackage).approval;
    await approvals[decision]({
        ...approval.target(ask),
    });
}

/** Publish a note in a run, answering its published title. */
const release = defineWorkflow(
    {
        name: "release",
        title: t`Release`,
        input: schema.object({ id: schema.string() }),
        output: schema.object({ title: schema.string() }),
    },
    NOTES,
);

/** Read the approvals of a store, as records. */
async function approvalsOf(store: TestWorkflow["served"]): Promise<Approval[]> {
    return (await store.database.select().from(approval.table)).map((row) =>
        Table.record(approval.table, row),
    );
}

/** Run the world until the universe asks an approval. */
async function approvalOf(fixture: TestWorkflow): Promise<Approval> {
    const failureOf = async () =>
        (await fixture.runs()).find((row) => row["state"] === "failed")?.["failure"];
    await fixture.when(
        async () =>
            (await approvalsOf(fixture.universal)).length > 0 || (await failureOf()) !== undefined,
    );
    const failure = await failureOf();
    if (failure !== undefined) {
        throw new TypeError(`run failed: ${JSON.stringify(failure)}`);
    }

    return single(await approvalsOf(fixture.universal));
}

/** Read the grant requests of a store, as records. */
async function requestsOf(store: TestWorkflow["served"]) {
    return (await store.database.select().from(grantRequest.table)).map((row) =>
        Table.record(grantRequest.table, row),
    );
}

test("ask approval for a call", async () => {
    // publish a note in a run alice starts, her grant to the serving installation giving publish once approved
    const fixture: TestWorkflow = await openWorkflow(release, async (step, input) => {
        const publish = note.call("publish", {
            spaceId: fixture.served.scope,
            id: input.id,
            title: "Final",
        });
        const published = await step.call("publish", publish);

        return { title: published.title };
    });
    const spaceId = fixture.served.scope;
    const { id } = await fixture.served
        .as(alice)
        .client(notesPackage)
        .note.create({ spaceId, title: "Plan" });
    await fixture.grant(alice, fixture.served.store.as(release.run).subject, [
        { permission: note.permission("read"), scope: spaceId },
        { permission: note.permission("publish"), scope: spaceId, mode: "approval" as const },
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);

    // start the run, and approve as alice
    await fixture.start(() => release.start({ id }, actor()));
    const ask = await approvalOf(fixture);
    await decideApproval(fixture, alice, ask, "approve");
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect alice asked, the request approved, and the note published
    const request = single(await requestsOf(fixture.universal));
    expect([ask.approver, request.permissions, request.state, run?.["output"]]).toEqual([
        alice,
        [{ permission: note.permission("publish"), scope: spaceId, objectId: id }],
        "approved",
        { title: "Final" },
    ]);
});

test("ask the person to widen a grant", async () => {
    // publish a note in a run alice starts, her grant to the serving installation giving no publish
    const fixture: TestWorkflow = await openWorkflow(release, async (step, input) => {
        const publish = note.call("publish", {
            spaceId: fixture.served.scope,
            id: input.id,
            title: "Final",
        });
        const published = await step.call("publish", publish);

        return { title: published.title };
    });
    const spaceId = fixture.served.scope;
    const { id } = await fixture.served
        .as(alice)
        .client(notesPackage)
        .note.create({ spaceId, title: "Plan" });
    await fixture.grant(alice, fixture.served.store.as(release.run).subject, [
        { permission: note.permission("read"), scope: spaceId },
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);

    // start the run, and approve as alice
    await fixture.start(() => release.start({ id }, actor()));
    await decideApproval(fixture, alice, await approvalOf(fixture), "approve");
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect the request approved, and the note published
    const request = single(await requestsOf(fixture.universal));
    expect([request.permissions, request.state, run?.["output"]]).toEqual([
        [{ permission: note.permission("publish"), scope: spaceId, objectId: id }],
        "approved",
        { title: "Final" },
    ]);
});

/** Archive a note in a run, answering its title once archived. */
const tidy = defineWorkflow(
    {
        name: "tidy",
        title: t`Tidy`,
        input: schema.object({ id: schema.string() }),
        output: schema.object({ title: schema.string() }),
    },
    NOTES,
);

test("ask sign-in for a call", async () => {
    // archive a note in a run alice starts, archiving asking her own recent sign-in
    const fixture: TestWorkflow = await openWorkflow(tidy, async (step, input) => {
        const archive = note.call("archive", { spaceId: fixture.served.scope, id: input.id });
        const archived = await step.call("archive", archive);

        return { title: archived.title };
    });
    const spaceId = fixture.served.scope;
    const { id } = await fixture.served
        .as(alice)
        .client(notesPackage)
        .note.create({ spaceId, title: "Plan" });
    await fixture.grant(alice, fixture.served.store.as(tidy.run).subject, [
        { permission: note.permission("archive"), scope: spaceId },
        { permission: grantRequest.permission("open"), scope: alice.id },
    ]);

    // start the run, and approve as alice with two factors
    await fixture.start(() => tidy.start({ id }, actor()));
    const ask = await approvalOf(fixture);
    const at = fixture.universal.store.clock.now();
    const credential = {
        kind: "session",
        id: "session-alice",
        audience: objectPackage.id,
        verifiedAt: at,
        expiresAt: at + MINUTE,
        assurance: { level: 2, authenticatedAt: at },
    };
    await fixture.universal.store.mutate(AccessContext.of(Caller.of(alice), at, { credential }), {
        id: RequestId.create(fixture.environment),
        calls: [approval.call("approve", approval.target(ask))],
    });
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect the step-up asked, and the note archived
    const request = single(await requestsOf(fixture.universal));
    expect([request.stepUp, ask.stepUp, run?.["output"]]).toEqual([
        { assurance: 2, maxAge: 15 * 60 * 1000 },
        { assurance: 2, maxAge: 15 * 60 * 1000 },
        { title: "Archived" },
    ]);
});

test("ask the space for a role's approval", async () => {
    // publish a note in a run bob starts, bob's role giving publish once another approves
    const fixture: TestWorkflow = await openWorkflow(release, async (step, input) => {
        const publish = note.call("publish", {
            spaceId: fixture.served.scope,
            id: input.id,
            title: "Final",
        });
        const published = await step.call("publish", publish);

        return { title: published.title };
    });
    const spaceId = fixture.served.scope;
    const { id } = await fixture.served
        .as(alice)
        .client(notesPackage)
        .note.create({ spaceId, title: "Plan" });
    const access = fixture.served.as(alice).client(objectPackage);
    const reviewed = await access.role.create({
        scope: spaceId,
        name: "reviewed",
        description: "Reads notes, publishes them once another approves, and asks for grants",
        permissions: [
            note.permission("read"),
            { ...note.permission("publish"), mode: "approval" },
            grantRequest.permission("open"),
        ],
    });
    await access.relationship.create({
        object: principal.space.reference(Scope.universe.id, spaceId),
        role: role.reference(reviewed.scope, reviewed.id),
        subject: bob,
    });
    await fixture.grant(bob, fixture.served.store.as(release.run).subject, [
        { permission: note.permission("read"), scope: spaceId },
        { permission: note.permission("publish"), scope: spaceId },
        { permission: grantRequest.permission("open"), scope: spaceId },
    ]);

    // start the run as bob, and approve as alice, a manager of the space
    await fixture.start(() => release.start({ id }, actor(bob)));
    await fixture.when(async () => (await approvalsOf(fixture.served)).length > 0);
    const ask = single(await approvalsOf(fixture.served));
    await decideApproval(fixture, alice, ask, "approve");
    const [run] = await fixture.waitUntil((rows) => rows[0]?.["state"] === "completed");

    // expect the space's managers asked, and the note published
    const space = principal.space.reference(Scope.universe.id, spaceId);
    expect([ask.approver, run?.["output"]]).toEqual([
        { ...space, relation: "manage" },
        { title: "Final" },
    ]);
});
