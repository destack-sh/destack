import { expect, onTestFinished, refusal, test } from "@destack/test";
import { type ObjectReference, Scope, Subject } from "@destack/sync";
import { nth, present, schema } from "@destack/schema";
import { asc, eq } from "@destack/db";
import {
    principal,
    invitation,
    relationship,
    type AccessContext,
    accessInvitation,
    accessRelationship,
    Authorization,
    Invitation,
    Manager,
    type RelationshipRequest,
    Relationship,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { LinkSecret } from "./link.ts";
import { ACCESS_MAPPINGS } from "../replica/replica.ts";
import { account, accountTable, homeMappings, mappings, node, policies } from "../test/fixture.ts";
import { openDatabase, openFixture, sessionCredential } from "../test/database.ts";
import { listRows } from "../test/listing.ts";

test("show relationships to readers", async () => {
    // open the fixture, where alice is the owner of node b and granted bob editing it
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, [...mappings, ...ACCESS_MAPPINGS]);
    const carol: AccessContext = {
        ...fixture.alice,
        subject: principal.user.reference("universe", "carol"),
        groups: [],
    };

    // list the relationships each caller may read
    const visible = async (context: AccessContext) => {
        const access = await authorizer.resolve(fixture.database.snapshot(), "personal", context);
        const rows = await listRows(
            authorizer,
            fixture.database.snapshot(),
            relationship.permission("read"),
            access,
            accessRelationship,
        );

        return rows
            .map(
                (row) =>
                    `${schema.string().parse(row["objectId"])}:${schema.string().parse(row["subjectId"])}`,
            )
            .toSorted(
                (left, right) => left.split(":")[1]?.localeCompare(right.split(":")[1] ?? "") ?? 0,
            );
    };

    // show the grant to its grantor and its subject, and to no one else
    expect(await visible(fixture.alice)).toEqual(["b:bob"]);
    expect(await visible(fixture.bob)).toEqual(["b:bob"]);
    expect(await visible(carol)).toEqual([]);

    // let carol read node b, and alice add dave as its concealed auditor
    const sharing = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            authorizer,
            fixture.database,
            () => fixture.alice,
            fixture.environment,
            call,
        );
    const object = node.reference("personal", "b");
    await sharing((authorization) =>
        Relationship.grant(
            {
                object,
                relation: "viewer",
                subject: principal.user.reference("universe", "carol"),
            },
            authorization,
        ),
    );
    await sharing((authorization) =>
        Relationship.grant(
            {
                object,
                relation: "auditor",
                subject: principal.user.reference("universe", "dave"),
            },
            authorization,
        ),
    );
    const dave: AccessContext = {
        ...fixture.alice,
        subject: principal.user.reference("universe", "dave"),
        groups: [],
    };

    // show every relationship to the reader, the auditor to its granter and itself only
    expect(await visible(carol)).toEqual(["b:bob", "b:carol"]);
    expect(await visible(fixture.bob)).toEqual(["b:bob", "b:carol"]);
    expect(await visible(fixture.alice)).toEqual(["b:bob", "b:carol", "b:dave"]);
    expect(await visible(dave)).toEqual(["b:bob", "b:carol", "b:dave"]);
});

test("show invitations", async () => {
    // open the fixture, where alice is the owner of node b and granted bob editing it
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, [...mappings, ...ACCESS_MAPPINGS]);
    const as = (id: string): AccessContext => ({
        ...fixture.alice,
        subject: principal.user.reference("universe", id),
        groups: [],
    });

    // let carol ask to view node b, and alice offer dave viewing it
    const object = node.reference("personal", "b");
    await Authorization.run(
        authorizer,
        fixture.database,
        () => as("carol"),
        fixture.environment,
        (authorization) =>
            Invitation.create(
                {
                    title: "Plans",
                    relationship: {
                        object,
                        relation: "viewer",
                        subject: principal.user.reference("universe", "carol"),
                    },
                },
                authorization,
            ),
    );
    await Authorization.run(
        authorizer,
        fixture.database,
        () => fixture.alice,
        fixture.environment,
        (authorization) =>
            Invitation.create(
                {
                    title: "Plans",
                    relationship: {
                        object,
                        relation: "viewer",
                        subject: principal.user.reference("universe", "dave"),
                    },
                },
                authorization,
            ),
    );

    // list the invitations each caller may read, by inviting principal and addressee
    const visible = async (context: AccessContext) => {
        const access = await authorizer.resolve(fixture.database.snapshot(), "personal", context);
        const rows = await listRows(
            authorizer,
            fixture.database.snapshot(),
            invitation.permission("read"),
            access,
            accessInvitation,
        );

        return rows
            .map(
                (row) =>
                    `${schema.string().parse(row["inviterId"])}>${schema.string().parse(row["subjectId"])}`,
            )
            .toSorted(
                (left, right) => left.split(">")[1]?.localeCompare(right.split(">")[1] ?? "") ?? 0,
            );
    };

    // show both to alice as grantor, and each other caller only its relationships
    const [carol, dave, alice] = ["carol", "dave", "alice"];
    expect(await visible(fixture.alice)).toEqual([`${carol}>${carol}`, `${alice}>${dave}`]);
    expect(await visible(as("carol"))).toEqual([`${carol}>${carol}`]);
    expect(await visible(as("dave"))).toEqual([`${alice}>${dave}`]);
    expect(await visible(fixture.bob)).toEqual([]);
});

test("read invitations per addressee", async () => {
    // let alice offer dave viewing node b
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const object = node.reference("personal", "b");
    const dave = principal.user.reference("universe", "dave");
    await Authorization.run(
        fixture.authorizer,
        fixture.database,
        () => fixture.alice,
        fixture.environment,
        (authorization) =>
            Invitation.create(
                {
                    title: "Plans",
                    relationship: { object, relation: "viewer", subject: dave },
                },
                authorization,
            ),
    );

    // read only the offer to dave, none to bob and none to dave on node a
    const snapshot = fixture.database.snapshot();
    const read = async (on: ObjectReference, addressee: Subject) =>
        (await Invitation.readOn(snapshot, on, addressee)).map((offer) => [
            offer.status,
            offer.relationship.object.id,
            offer.relationship.subject.id,
            offer.inviter?.id,
        ]);
    expect([
        await read(object, dave),
        await read(object, principal.user.reference("universe", "bob")),
        await read(node.reference("personal", "a"), dave),
    ]).toEqual([[["pending", "b", "dave", "alice"]], [], []]);
});

test("touch relationships once", async () => {
    // open the fixture, where alice is the owner of node b and granted bob editing it
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, mappings);
    const shared = node.reference("personal", "b");
    const touch = (context: AccessContext, request: RelationshipRequest) =>
        Authorization.run(
            authorizer,
            fixture.database,
            () => context,
            fixture.environment,
            (authorization) => Relationship.touch(request, authorization),
        );
    const viewer = (id: string): RelationshipRequest => ({
        object: shared,
        relation: "viewer",
        subject: principal.user.reference("universe", id),
    });

    // touch bob's grant and carol's new view twice as alice, and dave's view as bob
    const editing = await touch(fixture.alice, {
        object: shared,
        relation: "editor",
        subject: fixture.bob.subject,
    });
    const first = await touch(fixture.alice, viewer("carol"));
    const again = await touch(fixture.alice, viewer("carol"));
    const lapsing = await touch(fixture.alice, { ...viewer("carol"), expiresAt: 5000 });
    const refused = await refusal(touch(fixture.bob, viewer("dave")));

    // keep one row per relationship under its creator, answering the same one each time and
    //  setting a new expiry on it
    const rows = await fixture.database
        .select({
            id: accessRelationship.id,
            subjectId: accessRelationship.subjectId,
            createdById: accessRelationship.createdById,
            expiresAt: accessRelationship.expiresAt,
        })
        .from(accessRelationship)
        .where(eq(accessRelationship.objectId, "b"))
        .orderBy(asc(accessRelationship.subjectId));
    expect({ refused, again: again.id, lapsing: lapsing.id, rows }).toEqual({
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/bob' cannot manage node 'personal/b'",
        ],
        again: first.id,
        lapsing: first.id,
        rows: [
            { id: editing.id, subjectId: "bob", createdById: "alice", expiresAt: null },
            { id: first.id, subjectId: "carol", createdById: "alice", expiresAt: 5000 },
        ],
    });
});

test("keep required relationships", async () => {
    // create account-1 with alice as its root, and make bob a root too
    const fixture = await openDatabase();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const object = account.reference("universe", "account-1");
    const stepped = {
        ...fixture.alice,
        credential: {
            ...sessionCredential("alice", fixture.alice.now),
            assurance: { level: 2, authenticatedAt: fixture.alice.now },
        },
    };
    const asAlice = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(authorizer, fixture.database, () => stepped, fixture.environment, call);
    const root = (subject: Subject): RelationshipRequest => ({ object, relation: "root", subject });
    await fixture.database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    const alice = await asAlice(async (authorization) => {
        await authorization.create(object, {
            relationships: [{ relation: "root", subject: fixture.alice.subject }],
        });
        const [created] = await Relationship.read(authorization.transaction.view(), object, {
            relation: "root",
        });

        return present(created, "alice's root relationship");
    });
    const bob = await asAlice((authorization) =>
        Relationship.grant(root(fixture.bob.subject), authorization),
    );

    // revoke bob's root, then refuse revoking alice's, the last one
    await asAlice((authorization) => Relationship.revoke(object, bob.id, authorization));
    const refused = await refusal(
        asAlice((authorization) => Relationship.revoke(object, alice.id, authorization)),
    );

    // refuse a root that would lapse, and replacing alice's roots with none
    const lapsing = await refusal(
        asAlice((authorization) =>
            Relationship.grant(
                { ...root(fixture.bob.subject), expiresAt: fixture.alice.now + 60_000 },
                authorization,
            ),
        ),
    );
    const emptied = await refusal(
        asAlice((authorization) =>
            Relationship.replace(
                {
                    scope: object.scope,
                    objects: [account.typeReference],
                    relation: "root",
                    subject: fixture.alice.subject,
                },
                [],
                authorization,
            ),
        ),
    );

    // refuse a link for a named subject
    const link = await LinkSecret.create(fixture.environment);
    const named = await refusal(
        asAlice((authorization) =>
            Relationship.grant({ ...root(fixture.bob.subject), link }, authorization),
        ),
    );

    // move the last root to bob in one change
    await asAlice((authorization) =>
        Relationship.change(alice.id, root(fixture.bob.subject), authorization),
    );
    const roots = await fixture.database
        .select({ subjectId: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(eq(accessRelationship.relation, "root"));
    const last = [
        "PRECONDITION_FAILED",
        "RELATIONSHIP_BLOCKED",
        "cannot remove 'root' of account 'account-1': the last one",
    ];
    expect({ refused, lapsing, emptied, named, roots }).toEqual({
        refused: last,
        lapsing: [
            "BAD_REQUEST",
            "RELATIONSHIP_EXPIRY_INVALID",
            "relationship expiry is invalid: a required relationship cannot expire",
        ],
        emptied: last,
        named: [
            "BAD_REQUEST",
            "RELATIONSHIP_INVALID",
            "relationship is invalid: a link shares with anyone",
        ],
        roots: [{ subjectId: "bob" }],
    });
});

test("refuse relating to another's object under one's own scope", async () => {
    // let alice own account-1 and bob account-2, each its root
    const fixture = await openDatabase();
    onTestFinished(() => fixture.close());
    const { database, environment, alice, bob } = fixture;
    const authorizer = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const as = <Value>(
        caller: AccessContext,
        call: (authorization: Authorization) => Promise<Value>,
    ) => Authorization.run(authorizer, database, () => caller, environment, call);
    const accounts = [
        [account.reference("universe", "account-1"), alice],
        [account.reference("universe", "account-2"), bob],
    ] as const;
    for (const [object, caller] of accounts) {
        await database.insert(accountTable).values({ id: object.id, scope: "universe" });
        await as(caller, (authorization) =>
            authorization.create(object, {
                relationships: [{ relation: "root", subject: caller.subject }],
            }),
        );
    }

    // name alice's account inside bob's, which bob may not relate to in either way
    const stepped = {
        ...bob,
        credential: {
            ...sessionCredential("bob", bob.now),
            assurance: { level: 2, authenticatedAt: bob.now },
        },
    };
    const root = (scope: string, id: string) =>
        as(stepped, (authorization) =>
            Relationship.grant(
                {
                    object: account.reference(scope, id),
                    relation: "root",
                    subject: principal.user.reference("universe", "carol"),
                },
                authorization,
            ),
        );
    const own = await root("universe", "account-2");
    const refused = [
        await refusal(root("account-2", "account-1")),
        await refusal(root("universe", "account-1")),
    ];
    expect([own.object.id, refused]).toEqual([
        "account-2",
        [denial("account-2/account-1"), denial("universe/account-1")],
    ]);
});

test("replace a subject's relationships", async () => {
    // open the fixture, where bob edits node b
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const worker = principal.installation.reference("personal", "worker");
    const selection = {
        scope: "personal",
        objects: [{ packageId: node.definition.packageId, type: node.name }],
        relation: "editor",
        subject: worker,
    };
    const first = node.reference("personal", "a");
    const second = node.reference("personal", "b");
    const third = node.reference("personal", "c");
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            fixture.authorizer,
            fixture.database,
            () => fixture.alice,
            fixture.environment,
            call,
        );
    const wanting = (...objects: ObjectReference[]) =>
        objects.map((object) => ({ object, relation: "editor", subject: worker }));
    const related = async () =>
        (
            await fixture.database
                .select({
                    objectId: accessRelationship.objectId,
                    subjectId: accessRelationship.subjectId,
                })
                .from(accessRelationship)
                .where(eq(accessRelationship.relation, "editor"))
                .orderBy(asc(accessRelationship.objectId), asc(accessRelationship.subjectId))
        ).map((row) => `${row.objectId}:${row.subjectId}`);

    // relate the worker to a and b next to bob's grant
    await owner((authorization) =>
        Relationship.replace(selection, wanting(first, second), authorization),
    );
    expect(await related()).toEqual(["a:worker", "b:bob", "b:worker"]);

    // move the worker from a to c without touching b's relationship or bob's grant
    const [stored] = await fixture.database
        .select({ id: accessRelationship.id })
        .from(accessRelationship)
        .where(eq(accessRelationship.objectId, "b"))
        .orderBy(asc(accessRelationship.subjectId))
        .limit(1)
        .offset(1);
    if (stored === undefined) {
        throw new Error("node b has no worker relationship");
    }
    await owner((authorization) =>
        Relationship.replace(selection, wanting(second, third), authorization),
    );
    const [unchanged] = await fixture.database
        .select({ id: accessRelationship.id })
        .from(accessRelationship)
        .where(eq(accessRelationship.id, stored.id));
    expect([await related(), unchanged]).toEqual([["b:bob", "b:worker", "c:worker"], stored]);

    // remove every relationship of the worker
    await owner((authorization) => Relationship.replace(selection, wanting(), authorization));
    expect(await related()).toEqual(["b:bob"]);

    // refuse bob, who edits b without sharing it
    expect(
        await refusal(
            Authorization.run(
                fixture.authorizer,
                fixture.database,
                () => fixture.bob,
                fixture.environment,
                (authorization) => Relationship.replace(selection, wanting(second), authorization),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'node.manage' is forbidden: user 'universe/bob' cannot manage node 'personal/b'",
    ]);
});

test("store declared relationships", async () => {
    // open the fixture, where alice is the owner of every node
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const owner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            fixture.authorizer,
            fixture.database,
            () => fixture.alice,
            fixture.environment,
            call,
        );
    const manager = Manager.schema.parse({
        installationId: "installation-01996ab0-0000-7000-8000-000000000001",
        packageId: "package-01996ab0-0000-7000-8000-000000000002",
        name: "editor",
    });
    const declaring = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        owner((authorization) => call(authorization.applying(manager)));
    const selection = { scope: "personal" };
    const managed = async () =>
        (
            await fixture.database
                .select({ id: accessRelationship.id, objectId: accessRelationship.objectId })
                .from(accessRelationship)
                .where(eq(accessRelationship.managerName, "editor"))
        ).map((row) => [row.objectId, row.id] as const);

    // store carol's managed grant on a twice under the same identifier
    await declaring((authorization) =>
        Relationship.replace(selection, [carolEditing("a")], authorization),
    );
    const first = await managed();
    await declaring((authorization) =>
        Relationship.replace(selection, [carolEditing("a")], authorization),
    );
    expect([first.length, nth(first, 0)[0], await managed()]).toEqual([1, "a", first]);

    // refuse alice and another declaration of the package revoking the managed grant, and move it through its declaration
    const id = nth(nth(first, 0), 1);
    const revoke = (authorization: Authorization) =>
        Relationship.revoke(node.reference("personal", "a"), id, authorization);
    const other = { ...manager, name: "viewer" };
    const refused = [
        await refusal(owner(revoke)),
        await refusal(owner((authorization) => revoke(authorization.applying(other)))),
    ];
    await declaring((authorization) =>
        Relationship.replace(selection, [carolEditing("c")], authorization),
    );
    const moved = await managed();

    // release the grant as its stack does, then keep it through the declaration's next replace and let alice revoke it
    const [, released] = present(moved[0], "the moved grant");
    await fixture.database.transaction(
        async (transaction) =>
            await transaction
                .update(accessRelationship)
                .set({ detachedAt: 1 })
                .where(eq(accessRelationship.id, released)),
    );
    await declaring((authorization) => Relationship.replace(selection, [], authorization));
    const kept = await managed();
    const revoked = await refusal(
        owner((authorization) =>
            Relationship.revoke(node.reference("personal", "c"), released, authorization),
        ),
    );
    const message = "cannot change 'relationship': managed by its declaration, so detach it first";
    expect({ refused, moved: moved.map(([objectId]) => objectId), kept, revoked }).toEqual({
        refused: [
            ["PRECONDITION_FAILED", "DECLARATION_BLOCKED", message],
            ["PRECONDITION_FAILED", "DECLARATION_BLOCKED", message],
        ],
        moved: ["c"],
        kept: moved,
        revoked: "done",
    });
});

/** Request carol's editing of one personal node. */
function carolEditing(id: string): RelationshipRequest {
    return {
        object: node.reference("personal", id),
        relation: "editor",
        subject: principal.user.reference("universe", "carol"),
    };
}

/** Write the refusal of bob administering an account. */
function denial(object: string): string[] {
    return [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'account.administer' is forbidden: user 'universe/bob' cannot administer account '${object}'`,
    ];
}
