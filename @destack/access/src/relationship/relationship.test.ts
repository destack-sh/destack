import { expect, onTestFinished, refusal, test } from "@destack/test";
import { type ObjectReference, Scope, Subject } from "@destack/sync";
import { PackageId } from "@destack/package";
import { present, schema } from "@destack/schema";
import { asc, eq } from "@destack/db";
import {
    principal,
    invitation,
    relationship,
    type AccessContext,
    accessInvitation,
    accessRelationship,
    Authorization,
    Contact,
    Invitation,
    type RelationshipRequest,
    Relationship,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { LinkSecret } from "./link.ts";
import { ACCESS_MAPPINGS } from "../replica/replica.ts";
import { account, accountTable, homeMappings, mappings, node, policies } from "../test/fixture.ts";
import { openDatabase, openFixture, sessionCredential } from "../test/database.ts";
import { listRows } from "../test/listing.ts";

test("show relationships to their granters and subjects", async () => {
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

    // show every relationship to the granter, and each reader their own
    expect(await visible(fixture.alice)).toEqual(["b:bob", "b:carol", "b:dave"]);
    expect(await visible(carol)).toEqual(["b:carol"]);
    expect(await visible(fixture.bob)).toEqual(["b:bob"]);
    expect(await visible(dave)).toEqual(["b:dave"]);
});

test("show relationships with an address to its person", async () => {
    // let alice share node b with two addresses, one of them concealed
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { alice, database, environment } = fixture;
    const authorizer = new Authorizer(policies, [...mappings, ...ACCESS_MAPPINGS]);
    const object = node.reference("personal", "b");
    const shares = { viewer: "carol@example.com", auditor: "dave@example.com" };
    for (const [relation, address] of Object.entries(shares)) {
        const subject = Contact.subject(Contact.email(address));
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) => Relationship.grant({ object, relation, subject }, authorization),
        );
    }

    // list the relationships a person with some proven addresses may read
    const visible = async (id: string, addresses: readonly string[]) => {
        const access = await authorizer.resolve(database.snapshot(), "personal", {
            ...alice,
            subject: principal.user.reference("universe", id),
            groups: [],
            contacts: addresses.map((address) => Contact.email(address)),
        });
        const read = relationship.permission("read");
        const rows = await listRows(
            authorizer,
            database.snapshot(),
            read,
            access,
            accessRelationship,
        );

        return rows.map((row) => row["subjectId"]);
    };

    // expect each person to read the share with their own address alone
    expect({
        carol: await visible("carol", [shares.viewer]),
        dave: await visible("dave", [shares.auditor]),
        unproven: await visible("dave", []),
        other: await visible("erin", ["erin@example.com"]),
    }).toEqual({
        carol: [`email:${shares.viewer}`],
        dave: [`email:${shares.auditor}`],
        unproven: [],
        other: [],
    });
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

test("grant an expired relationship again", async () => {
    // let carol view node b as alice until 5000
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, mappings);
    const grant = (now: number, expiresAt?: number) =>
        Authorization.run(
            authorizer,
            fixture.database,
            () => ({ ...fixture.alice, now }),
            fixture.environment,
            (authorization) =>
                Relationship.grant(
                    {
                        object: node.reference("personal", "b"),
                        relation: "viewer",
                        subject: principal.user.reference("universe", "carol"),
                        ...(expiresAt === undefined ? {} : { expiresAt }),
                    },
                    authorization,
                ),
        );
    await grant(1000, 5000);

    // grant it again just before it expires, and once it has
    const early = await refusal(grant(4999));
    const again = await grant(5000);

    // expect the new one alone
    const rows = await fixture.database
        .select({ id: accessRelationship.id, expiresAt: accessRelationship.expiresAt })
        .from(accessRelationship)
        .where(eq(accessRelationship.subjectId, "carol"));
    expect({ early, rows }).toEqual({
        early: ["CONFLICT", "RELATIONSHIP_EXISTS", "relationship already exists"],
        rows: [{ id: again.id, expiresAt: null }],
    });
});

test("refuse an unknown relation", async () => {
    // open the fixture, where alice owns node b
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const authorizer = new Authorizer(policies, mappings);
    const asAlice = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            authorizer,
            fixture.database,
            () => fixture.alice,
            fixture.environment,
            call,
        );
    const request = {
        object: node.reference("personal", "b"),
        relation: "reader",
        subject: fixture.bob.subject,
    };

    // grant it and list its invitations
    const granted = await refusal(
        asAlice((authorization) => Relationship.grant(request, authorization)),
    );
    const listed = await refusal(
        asAlice((authorization) => Invitation.list(request, { limit: 1 }, authorization)),
    );
    const expected = [
        "BAD_REQUEST",
        "RELATIONSHIP_INVALID",
        "relationship is invalid: 'node' has no relation 'reader'",
    ];
    expect({ granted, listed }).toEqual({ granted: expected, listed: expected });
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

    // refuse a root that would lapse
    const lapsing = await refusal(
        asAlice((authorization) =>
            Relationship.grant(
                { ...root(fixture.bob.subject), expiresAt: fixture.alice.now + 60_000 },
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
    expect({ refused, lapsing, named, roots }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "RELATIONSHIP_BLOCKED",
            "cannot remove 'root' of account 'account-1': the last one",
        ],
        lapsing: [
            "BAD_REQUEST",
            "RELATIONSHIP_EXPIRY_INVALID",
            "relationship expiry is invalid: a required relationship cannot expire",
        ],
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

test("declare a subject's relationships beside granted ones", async () => {
    // open the fixture, where bob edits node b and alice is the owner of every node
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const worker = principal.installation.reference("personal", "worker");
    const stack = {
        installationId: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-000000000001"),
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-000000000002"),
    };
    const as = <Value>(
        caller: AccessContext,
        call: (authorization: Authorization) => Promise<Value>,
    ) =>
        Authorization.run(
            fixture.authorizer,
            fixture.database,
            () => caller,
            fixture.environment,
            call,
        );
    const declare = (ids: readonly string[], caller = fixture.alice) =>
        as(caller, (authorization) =>
            Relationship.declare(
                {
                    scope: "personal",
                    type: node.typeReference,
                    ids,
                    relation: "editor",
                    subject: worker,
                    stack,
                },
                authorization,
            ),
        );
    const related = async () => {
        const rows = await fixture.database
            .select()
            .from(accessRelationship)
            .where(eq(accessRelationship.relation, "editor"))
            .orderBy(asc(accessRelationship.objectId), asc(accessRelationship.subjectId));

        return rows.map(({ id, objectId, subjectId, managerName, expiresAt }) => ({
            id,
            expiresAt,
            name: `${objectId}:${subjectId}`,
            manager: managerName,
        }));
    };
    const listed = async () =>
        (await related()).map(({ name, manager, expiresAt }) => [name, manager, expiresAt]);

    // grant c at runtime, then declare a and b
    await as(fixture.alice, (authorization) =>
        Relationship.grant(
            {
                object: node.reference("personal", "c"),
                relation: "editor",
                subject: worker,
                expiresAt: fixture.alice.now + 60_000,
            },
            authorization,
        ),
    );
    await declare(["a", "b"]);
    const declared = await listed();

    // declare b alone, leaving its relationship and the granted ones as they are
    const before = await related();
    await declare(["b"]);
    const moved = await related();
    expect({ declared, moved }).toEqual({
        declared: [
            ["a:worker", "editor/node/a", null],
            ["b:bob", null, null],
            ["b:worker", "editor/node/b", null],
            ["c:worker", null, fixture.alice.now + 60_000],
        ],
        moved: before.slice(1),
    });

    // refuse alice revoking a declared relationship herself
    const [, stored] = moved;
    const revoked = await refusal(
        as(fixture.alice, (authorization) =>
            Relationship.revoke(
                node.reference("personal", "b"),
                present(stored, "the declared relationship").id,
                authorization,
            ),
        ),
    );

    // declare the granted c, then nothing, and refuse bob declaring what he may not share
    await declare(["c"]);
    const taken = await listed();
    await declare([]);
    const dropped = await listed();
    const denied = await refusal(declare(["b"], fixture.bob));
    expect({ revoked, taken, dropped, denied }).toEqual({
        revoked: [
            "PRECONDITION_FAILED",
            "DECLARATION_BLOCKED",
            "cannot change 'relationship': managed by its declaration, so detach it first",
        ],
        taken: [
            ["b:bob", null, null],
            ["c:worker", "editor/node/c", null],
        ],
        dropped: [["b:bob", null, null]],
        denied: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/bob' cannot manage node 'personal/b'",
        ],
    });
});

/** Write the refusal of bob administering an account. */
function denial(object: string): string[] {
    return [
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'account.administer' is forbidden: user 'universe/bob' cannot administer account '${object}'`,
    ];
}
