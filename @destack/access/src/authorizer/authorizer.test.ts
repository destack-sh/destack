import { VIEWER_ROLE } from "../role/table.ts";
import { testSimulation, TEST_START } from "@destack/test/world";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TelemetryScope } from "@destack/telemetry";
import { TestDatabase } from "@destack/db/test";
import type { FamilyError } from "@destack/error";
import {
    defineTable,
    eq,
    Table,
    TABLE,
    text,
    integer,
    defineDatabase,
    asc,
    Key,
    type Row,
} from "@destack/db";
import { type DatabaseConnection, type Snapshot, Transaction } from "@destack/db/database";
import { nth, Identifier, present, schema } from "@destack/schema";
import {
    type ObjectReference,
    replica,
    replicaKey,
    replicaPosition,
    Scope,
    Subject,
} from "@destack/sync";
import {
    AccessError,
    type AccessExpression,
    type AccessReason,
    ACCESS_PACKAGE_ID,
    accessGrant,
    Grant,
    type GrantPermission,
    WILDCARD,
    Contact,
    Policy,
    principal,
    relation,
    through,
    AccessContext,
    Caller,
    ANONYMOUS,
    anyone,
    accessRelationship,
    LinkSecret,
    Invitation,
    Relationship,
    Manager,
    resource,
    TableMapping,
    Authorization,
    CONTAINED,
    contained,
    none,
    intersection,
    union,
    accessRole,
    subjectSet,
    permission,
    PermissionReference,
    universe,
    readersOf,
    grantersOf,
} from "../index.ts";
import { Authorizer, Access, type ResolveOptions } from "../authorizer.ts";
import {
    account,
    cell,
    entity,
    group,
    item,
    mappings,
    module1,
    node,
    policies,
    rows,
    space,
    module4,
    accountTable,
    fixtureDatabase,
    groupTable,
    regionTable,
    spaceTable,
    teamTable,
    fixtureTables,
    homeMappings,
} from "../test/fixture.ts";
import { OWNER_ROLE, Role } from "../role/index.ts";
import { openFixture, sessionCredential, userSubject } from "../test/database.ts";
import { TestAccess } from "../test/access.ts";
import { listRows, isListed } from "../test/listing.ts";
import { Lookup } from "./lookup.ts";
import { accessTables } from "../replica/replica.ts";
import type { Environment } from "@destack/environment";

/** The relationships of other subjects the stress test adds to a scope. */
const STRESS_RELATIONSHIPS = 2000;

/** Provide an isolated database with notes and an explicit editor grant. */
const databaseTest = test.extend<{
    fixture: Awaited<ReturnType<typeof openFixture>>;
}>({
    fixture: async ({ task: _task }, use) => {
        const fixture = await openFixture();
        try {
            await use(fixture);
        } finally {
            await fixture.close();
        }
    },
});

databaseTest("authorize notes, ranges and world entities", async ({ fixture }) => {
    const { database, authorizer, alice, bob, environment } = fixture;

    // retain the prepared mapping when the caller changes its input records
    const selections = mappings.map((mapping) => ({
        ...mapping,
        relations: { ...mapping.relations },
        attributes: { ...mapping.attributes },
    }));
    const query = new Authorizer(policies, selections);
    const nodeSelection = selections.find((mapping) => mapping.policy === node);
    const cellSelection = selections.find((mapping) => mapping.policy === cell);
    if (nodeSelection === undefined || cellSelection === undefined) {
        throw new Error("the fixture maps nodes and cells");
    }
    nodeSelection.relations["owner"] = { column: "parent", scope: "other" };
    cellSelection.attributes["row"] = "column";

    expect(
        (
            await listRows(
                query,
                database.snapshot(),
                node.permission("write"),
                await query.resolve(database.snapshot(), "personal", bob),
                item,
            )
        ).map((row) => ({ id: row["id"] })),
    ).toEqual([{ id: "b" }]);
    expect(
        await refusal(
            Authorization.run(
                authorizer,
                database,
                () => bob,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "b"),
                            relation: "editor",
                            subject: userSubject("alice"),
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'node.manage' is forbidden: user 'universe/bob' cannot manage node 'personal/b'",
    ]);

    // select each example's editable rows for its caller
    const elevated = {
        ...bob,
        attributes: { team: 1, phase: "write" },
        credential: {
            ...sessionCredential("bob", bob.now),
            assurance: { level: 2, authenticatedAt: bob.now },
        },
    };
    const examples = [
        { type: node, context: bob, editable: ["b"] },
        {
            type: cell,
            context: {
                ...alice,
                attributes: {
                    "first-row": 1,
                    "last-row": 3,
                    "first-column": 1,
                    "last-column": 1,
                },
            },
            editable: ["a", "b"],
        },
        { type: entity, context: elevated, editable: ["a"] },
    ];
    for (const { type, context, editable } of examples) {
        const selected = (
            await listRows(
                authorizer,
                database.snapshot(),
                type.permission("write"),
                await authorizer.resolve(database.snapshot(), "personal", context),
                item,
            )
        ).map((row) => ({ id: row["id"] }));
        expect(selected.map((row) => row.id)).toEqual(editable);
    }

    // apply the elevated edit permission only after recent strong authentication
    const stale = {
        ...elevated,
        credential: {
            ...sessionCredential("bob", bob.now),
            assurance: { level: 2, authenticatedAt: bob.now - 3_600_000 },
        },
    };
    expect(
        (
            await listRows(
                authorizer,
                database.snapshot(),
                entity.permission("write"),
                await authorizer.resolve(database.snapshot(), "personal", stale),
                item,
            )
        ).map((row) => ({ id: row["id"] })),
    ).toEqual([]);

    // challenge the stale caller for the elevation's authentication, and refuse one no authentication allows
    const snapshot = database.snapshot();
    const refusals = [];
    for (const context of [stale, { ...stale, attributes: { team: 1, phase: "view" } }]) {
        const access = await authorizer.resolve(snapshot, "personal", context);
        refusals.push(
            await authorizer
                .require(
                    snapshot,
                    [entity.permission("write")],
                    entity.reference("personal", "a"),
                    access,
                )
                .catch((error: FamilyError<AccessReason>) => [
                    error.reason,
                    error.message,
                    error.data,
                ]),
        );
    }
    expect(refusals).toEqual([
        [
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: authentication assurance is too low",
            {
                permission: entity.permission("write"),
                scope: "personal",
                objectId: "a",
                assurance: 2,
                maxAge: 15 * 60 * 1000,
            },
        ],
        [
            "PERMISSION_DENIED",
            "permission 'entity.write' is forbidden: user 'universe/bob' cannot write entity 'personal/a'",
            { permission: entity.permission("write"), scope: "personal", objectId: "a" },
        ],
    ]);
});

databaseTest(
    "share notes through wildcards and expiring, revocable credentials",
    async ({ fixture }) => {
        const { database, authorizer, alice, environment } = fixture;
        // relate every user to a note, but no anonymous caller
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Relationship.grant(
                    {
                        object: node.reference("personal", "a"),
                        relation: "viewer",
                        subject: principal.user.reference("*", "*"),
                    },
                    authorization,
                ),
        );
        const carolContext = {
            ...alice,
            subject: principal.user.reference("universe", "carol"),
            groups: [],
        };
        const anonymous = { ...alice, subject: ANONYMOUS, groups: [] };
        for (const [context, expected] of [
            [carolContext, [{ id: "a" }]],
            [anonymous, []],
        ] as const) {
            expect(
                (
                    await listRows(
                        authorizer,
                        database.snapshot(),
                        node.permission("read"),
                        await authorizer.resolve(database.snapshot(), "personal", context),
                        item,
                    )
                ).map((row) => ({ id: row["id"] })),
            ).toEqual(expected);
        }
        const shared = await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                link(
                    {
                        object: node.reference("personal", "b"),
                        relation: "subtree-editor",
                        expiresAt: 2000,
                    },
                    authorization,
                ),
        );

        // let anyone presenting the link edit the subtree until it expires
        const visitor = {
            ...anonymous,
            contacts: [],
            linkSecrets: [await LinkSecret.digest(shared.secret, environment.crypto)],
        };
        await expectEditable(database, authorizer, node, visitor, ["b", "c"]);
        await expectEditable(database, authorizer, node, { ...visitor, now: 2000 }, []);
        const stranger = {
            ...anonymous,
            contacts: [],
            linkSecrets: [(await LinkSecret.create(environment)).digest],
        };
        await expectEditable(database, authorizer, node, stranger, []);

        // revoke the link by deleting its relationship
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Relationship.revoke(node.reference("personal", "b"), shared.id, authorization),
        );
        await expectEditable(database, authorizer, node, visitor, []);

        // create a second link beside another, and refuse writing an existing relationship again
        const first = await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                link(
                    {
                        object: node.reference("personal", "a"),
                        relation: "viewer",
                    },
                    authorization,
                ),
        );
        const second = await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                link(
                    {
                        object: node.reference("personal", "a"),
                        relation: "viewer",
                    },
                    authorization,
                ),
        );
        expect(second.id).not.toBe(first.id);
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => alice,
                    environment,
                    (authorization) =>
                        Relationship.grant(
                            {
                                object: node.reference("personal", "b"),
                                relation: "editor",
                                subject: userSubject("bob"),
                            },
                            authorization,
                        ),
                ),
            ),
        ).toEqual(["CONFLICT", "RELATIONSHIP_EXISTS", "relationship already exists"]);
    },
);

databaseTest(
    "apply invited relationships only once a grantor or the addressee accepts",
    async ({ fixture }) => {
        const { database, authorizer, alice, bob, environment } = fixture;
        const carolContext: AccessContext = {
            ...alice,
            subject: principal.user.reference("universe", "carol"),
            groups: [],
            contacts: [Contact.email("carol@example.com")],
        };
        const dave: AccessContext = {
            ...alice,
            subject: principal.user.reference("universe", "dave"),
            groups: [],
        };

        // let carol ask for access without it applying until the owner accepts
        const asked = await Authorization.run(
            authorizer,
            database,
            () => carolContext,
            environment,
            (authorization) =>
                Invitation.create(
                    {
                        title: "Plans",
                        relationship: {
                            object: node.reference("personal", "c"),
                            relation: "editor",
                            subject: userSubject("carol"),
                        },
                        purpose: "review the draft",
                    },
                    authorization,
                ),
        );
        await expectEditable(database, authorizer, node, carolContext, []);
        expect(
            (
                await Authorization.run(
                    authorizer,
                    database,
                    () => alice,
                    environment,
                    (authorization) =>
                        Invitation.list(
                            { object: node.reference("personal", "c") },
                            {
                                limit: 10,
                            },
                            authorization,
                        ),
                )
            ).map((invitation) => [invitation.id, invitation.purpose]),
        ).toEqual([[asked.id, "review the draft"]]);

        // hide the lapsed invitation and refuse unbounded pages
        expect(
            await Authorization.run(
                authorizer,
                database,
                () => ({
                    ...alice,
                    now: asked.expiresAt,
                }),
                environment,
                (authorization) =>
                    Invitation.list(
                        { object: node.reference("personal", "c") },
                        { limit: 10 },
                        authorization,
                    ),
            ),
        ).toEqual([]);
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => alice,
                    environment,
                    (authorization) =>
                        Invitation.list(
                            { object: node.reference("personal", "c") },
                            { limit: 101 },
                            authorization,
                        ),
                ),
            ),
        ).toEqual([
            "BAD_REQUEST",
            "PAGE_INVALID",
            "invitation page limit is invalid: must be 1 to 100",
        ]);
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => carolContext,
                    environment,
                    (authorization) => Invitation.accept(asked.id, authorization),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/carol' cannot manage node 'personal/c'",
        ]);
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => carolContext,
                    environment,
                    (authorization) =>
                        Invitation.list(
                            { object: node.reference("personal", "c") },
                            { limit: 10 },
                            authorization,
                        ),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/carol' cannot manage node 'personal/c'",
        ]);
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) => Invitation.accept(asked.id, authorization),
        );
        await expectEditable(database, authorizer, node, carolContext, ["c"]);

        // offer access to an email address and bind it to whoever proves it
        const offered = await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Invitation.create(
                    {
                        title: "Plans",
                        relationship: {
                            object: node.reference("personal", "a"),
                            relation: "editor",
                            subject: Contact.subject(Contact.email("carol@example.com")),
                        },
                    },
                    authorization,
                ),
        );
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => dave,
                    environment,
                    (authorization) =>
                        Invitation.create(
                            {
                                title: "Plans",
                                relationship: {
                                    object: node.reference("personal", "a"),
                                    relation: "editor",
                                    subject: Contact.subject(Contact.email("dave@example.com")),
                                },
                            },
                            authorization,
                        ),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/dave' cannot manage node 'personal/a'",
        ]);
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => dave,
                    environment,
                    (authorization) => Invitation.accept(offered.id, authorization),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "INVITATION_ADDRESSEE_DENIED",
            "invitation is forbidden: addressed to someone else",
        ]);
        const assistant = principal.installation.reference("personal", "assistant");
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => ({
                        ...carolContext,
                        subject: userSubject("carol"),
                        actors: [assistant],
                        grants: [Identifier.create("grant", environment)],
                        permissions: [],
                    }),
                    environment,
                    (authorization) => Invitation.accept(offered.id, authorization),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "INVITATION_ADDRESSEE_DENIED",
            "invitation is forbidden: addressed to someone else",
        ]);
        await Authorization.run(
            authorizer,
            database,
            () => carolContext,
            environment,
            (authorization) => Invitation.accept(offered.id, authorization),
        );
        await expectEditable(database, authorizer, node, carolContext, ["a", "c"]);

        // let the addressee refuse an offer and a grantor reject a request
        const refused = await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Invitation.create(
                    {
                        title: "Plans",
                        relationship: {
                            object: node.reference("work", "d"),
                            relation: "editor",
                            subject: userSubject("bob"),
                        },
                    },
                    authorization,
                ),
        );
        await Authorization.run(
            authorizer,
            database,
            () => bob,
            environment,
            (authorization) => Invitation.withdraw(refused.id, authorization),
        );
        const rejected = await Authorization.run(
            authorizer,
            database,
            () => dave,
            environment,
            (authorization) =>
                Invitation.create(
                    {
                        title: "Plans",
                        relationship: {
                            object: node.reference("work", "d"),
                            relation: "editor",
                            subject: userSubject("dave"),
                        },
                    },
                    authorization,
                ),
        );
        expect(
            await refusal(
                Authorization.run(
                    authorizer,
                    database,
                    () => carolContext,
                    environment,
                    (authorization) => Invitation.withdraw(rejected.id, authorization),
                ),
            ),
        ).toEqual([
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.manage' is forbidden: user 'universe/carol' cannot manage node 'work/d'",
        ]);
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) => Invitation.withdraw(rejected.id, authorization),
        );
        await expectEditable(database, authorizer, node, dave, []);
        expect(
            await Authorization.run(
                authorizer,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Invitation.list(
                        { object: node.reference("work", "d") },
                        { limit: 10 },
                        authorization,
                    ),
            ),
        ).toEqual([]);
    },
);

databaseTest(
    "narrow a delegate to what its subject may and its signed grant gives",
    async ({ fixture }) => {
        const { database, authorizer, alice, bob, environment } = fixture;
        const assistant = principal.installation.reference("personal", "assistant");

        // store alice's and bob's personal scopes, where their grants live
        await database.transaction(
            async (transaction) =>
                await transaction.insert(Scope.table).values(
                    ["alice", "bob"].map((id) =>
                        Table.complete(Scope.table, {
                            scope: id,
                            parent: Scope.universe.id,
                            partition: Scope.universe.id,
                            packageId: ACCESS_PACKAGE_ID,
                            type: principal.user.name,
                            ancestors: [],
                        }),
                    ),
                ),
        );

        // grant the assistant editing a and b for each of them until 2000, refusing others' authority and sets
        const grant = (
            context: AccessContext,
            scope: string,
            delegate: Subject = assistant,
            permissions: GrantPermission[] = [editing("a"), editing("b")],
            app: { readonly packageId?: Identifier<"package"> } = {},
        ) =>
            Authorization.run(
                authorizer,
                database,
                () => context,
                environment,
                (authorization) =>
                    Grant.create(
                        scopeOf(scope),
                        Identifier.create("grant", environment),
                        {
                            delegate,
                            permissions,
                            expiresAt: 2000,
                            ...app,
                        },
                        authorization,
                    ),
            );
        const [forAlice, forBob] = [await grant(alice, "alice"), await grant(bob, "bob")];
        const personal = principal.space.reference(Scope.universe.id, "personal");
        const approve = (permissions: GrantPermission[]) =>
            new TestAccess(database, environment).replicateGrant(
                personal,
                assistant,
                permissions,
                alice.now,
                Identifier.create("grant", environment),
                "actors",
            );
        await approve([editing("a"), editing("b")]);
        const refusals = await Promise.all([
            outcome(grant(bob, "alice")),
            outcome(grant({ ...alice, permissions: [editing("a")] }, "alice")),
            outcome(grant(alice, "alice", { ...userSubject("carol"), relation: "member" })),
            outcome(grant(alice, "alice", assistant, [{ permission: WILDCARD }])),
            outcome(
                grant(alice, "alice", assistant, [
                    { permission: WILDCARD, scope: "alice", where: { app: "notes" } },
                ]),
            ),
            outcome(
                grant(alice, "alice", assistant, [{ ...editing("a"), where: { app: "notes" } }]),
            ),
            outcome(
                grant(alice, "alice", userSubject("carol"), [], {
                    packageId: Identifier.create("package", environment),
                }),
            ),
        ]);

        // allow the assistant what its subject may and the grant gives, and its subject's whole authority when impersonated
        const delegated = (context: AccessContext, granted: typeof forAlice) => ({
            ...context,
            ...Grant.caller(
                { subject: context.subject, actors: [assistant] },
                [granted],
                context.now,
            ),
            groups: context.groups,
        });
        await expectEditable(database, authorizer, node, delegated(alice, forAlice), ["a", "b"]);
        await expectEditable(database, authorizer, node, delegated(bob, forBob), ["b"]);
        await expectEditable(
            database,
            authorizer,
            node,
            { ...alice, subject: userSubject("alice"), actors: [userSubject("support")] },
            ["a", "b", "c"],
        );

        // narrow alice's grant to what the space lets the assistant edit
        await approve([editing("a")]);
        await expectEditable(database, authorizer, node, delegated(alice, forAlice), ["a"]);

        // bound the grant at its home
        await database.transaction(async (transaction) => {
            await transaction
                .insert(replica)
                .values({ name: "space", scope: "personal", tables: [] });
        });
        await expectEditable(database, authorizer, node, delegated(alice, forAlice), ["a"]);
        await database.transaction(async (transaction) => {
            await transaction.delete(replica).where(eq(replica.scope, "personal"));
        });

        // use the grant alone in a replica
        const replicating = new Authorizer(policies, mappings, {
            replicated: new Set([accessGrant]),
        });
        await expectEditable(database, replicating, node, delegated(alice, forAlice), ["a", "b"]);

        // narrow an unscoped grant in every scope
        const everywhere = await grant(alice, "alice", assistant, [
            { permission: node.permission("write"), objectId: "b" },
        ]);
        await expectEditable(database, authorizer, node, delegated(alice, everywhere), []);

        // refuse invalid grants
        expect({
            delegateScopes: [forAlice.delegate.scope, forBob.delegate.scope],
            refusals,
        }).toEqual({
            delegateScopes: ["personal", "personal"],
            refusals: [
                "AUTHORITY_DENIED: authority is forbidden: a principal can grant only its own authority",
                "AUTHORITY_DENIED: authority is forbidden: a principal can grant only its own authority",
                "DELEGATE_DENIED: grant is forbidden: needs one other principal as delegate",
                "PERMISSION_INVALID: wildcard is invalid: must have a scope",
                "PERMISSION_INVALID: wildcard is invalid: cannot have a condition",
                "PERMISSION_INVALID: condition is invalid: 'node' declares no attribute 'app'",
                "DELEGATE_DENIED: grant is forbidden: only an installation delegate runs a package",
            ],
        });
    },
);

databaseTest(
    "act for a delegator under its one grant to a delegate, replaced by a later grant, refused once lapsed and for a chain link without a grant",
    async ({ fixture }) => {
        const { database, authorizer, alice, environment } = fixture;
        const assistant = principal.installation.reference("personal", "assistant");
        await database.transaction(
            async (transaction) =>
                await transaction.insert(Scope.table).values(
                    Table.complete(Scope.table, {
                        scope: "alice",
                        parent: Scope.universe.id,
                        partition: Scope.universe.id,
                        packageId: ACCESS_PACKAGE_ID,
                        type: principal.user.name,
                        ancestors: [],
                    }),
                ),
        );

        // grant the assistant editing a, then editing b until 2000 in its place
        const grant = (objectId: string) =>
            Authorization.run(
                authorizer,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Grant.create(
                        scopeOf("alice"),
                        Identifier.create("grant", environment),
                        { delegate: assistant, permissions: [editing(objectId)], expiresAt: 2000 },
                        authorization,
                    ),
            );
        await grant("a");
        const later = await grant("b");

        // act for alice under the one live grant, under none once it lapsed, and not through a sub-agent the assistant never granted
        const parties = { delegator: alice.subject, delegate: assistant };
        const caller = await Grant.act(database.snapshot(), parties, 1000);
        const grants = await database.select().from(accessGrant);
        const subagent = principal.installation.reference("personal", "subagent");
        const chain = { subject: alice.subject, actors: [assistant, subagent] };
        expect({
            grants: grants.map((row) => row.id),
            caller: [caller.subject, caller.actors, caller.grants],
            lapsed: await outcome(Grant.act(database.snapshot(), parties, 2000)),
            unlinked: await outcome(Grant.chain(database.snapshot(), chain, 1000)),
        }).toEqual({
            grants: [later.id],
            caller: [alice.subject, [assistant], [later.id]],
            lapsed: "GRANT_DENIED: user 'alice' is forbidden: missing grant for installation 'assistant'",
            unlinked:
                "GRANT_DENIED: installation 'assistant' is forbidden: missing grant for installation 'subagent'",
        });
    },
);

databaseTest("give a chain what every grant it carries gives", async ({ fixture }) => {
    // let the assistant edit a and b, and its helper b and c
    const { database, alice, environment } = fixture;
    const assistant = principal.installation.reference("personal", "assistant");
    const helper = principal.installation.reference("personal", "helper");
    const sharing = {
        permission: node.permission("manage"),
        scope: "personal",
        mode: "approval" as const,
    };
    const access = new TestAccess(database, environment);
    const toAssistant = await access.replicateGrant(
        alice.subject,
        assistant,
        [editing("a"), editing("b"), sharing],
        1,
    );
    const toHelper = await access.replicateGrant(
        assistant,
        helper,
        [editing("b"), editing("c")],
        1,
    );
    const caller = AccessContext.of(
        Grant.caller(
            { subject: alice.subject, actors: [assistant, helper] },
            [toAssistant, toHelper],
            1000,
        ),
        1000,
    );
    const agentAlone = AccessContext.of(
        Grant.caller({ subject: alice.subject, actors: [assistant] }, [toAssistant], 1000),
        1000,
    );

    // give the helper what both grants allow
    expect([Grant.permissions(caller), Grant.permissions(agentAlone)]).toEqual([
        [editing("b")],
        [editing("a"), editing("b"), sharing],
    ]);
});

databaseTest(
    "resolve a caller in the same statements however many other subjects' relationships the scope has",
    async ({ fixture }) => {
        const { database, authorizer, bob, simulation } = fixture;
        const resolve = async () => {
            const before = await Recording.read(simulation.telemetry);
            const access = await authorizer.resolve(database.snapshot(), "personal", bob);

            return {
                statements: (await Recording.read(simulation.telemetry))
                    .since(before)
                    .count(TestDatabase.statements(database)),
                grants: [...access.grants.keys()].toSorted(),
            };
        };
        const relateMany = async (count: number, prefix: string) =>
            await database.transaction(
                async (transaction) =>
                    await transaction.insert(accessRelationship).values(
                        Array.from({ length: count }, (_, index) =>
                            Relationship.encode({
                                id: Identifier.create("relationship", fixture.environment),
                                object: node.reference("personal", `${prefix}-${index}`),
                                relation: "editor",
                                subject: userSubject(`${prefix}-stranger-${index}`),
                                createdAt: bob.now,
                                expiresAt: null,
                            }),
                        ).map((each) =>
                            Table.completeRow(
                                accessRelationship,
                                Table.values(accessRelationship, each),
                            ),
                        ),
                    ),
            );

        // warm the reads, then resolve bob after one other subject's relationship
        await resolve();
        await relateMany(1, "single");
        const few = await resolve();

        // relate many other subjects to notes of the scope, then resolve bob again
        await relateMany(STRESS_RELATIONSHIPS, "stress");
        const many = await resolve();

        // read the same statements and grants either way
        expect(many).toEqual(few);
    },
);

databaseTest("count cache hits, misses and skips of each resolution", async ({ fixture }) => {
    const { database, authorizer, bob, simulation } = fixture;
    const scope = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
    const insert = async (transaction: Transaction, id: string, subject: Subject) =>
        await transaction.write({
            table: accessRelationship,
            before: null,
            after: Table.complete(accessRelationship, {
                ...Relationship.encode({
                    id: Identifier.create("relationship", fixture.environment),
                    object: node.reference("personal", id),
                    relation: "editor",
                    subject,
                    createdAt: bob.now,
                    expiresAt: null,
                }),
                ...Manager.values(null),
            }),
        });
    const resolve = async (snapshot: Snapshot) =>
        await scope.span("test.resolve", {}, async () => {
            await authorizer.resolve(snapshot, "personal", bob);
        });

    // resolve twice, then after a commit, then after writing another subject's relationship and bob's
    const stranger = userSubject("stranger");
    await resolve(database.snapshot());
    await resolve(database.snapshot());
    await database.commit(async (transaction) => await insert(transaction, "a", stranger));
    await resolve(database.snapshot());
    await database.commit(async (transaction) => {
        await insert(transaction, "b", stranger);
        await resolve(transaction.view());
        await insert(transaction, "c", bob.subject);
        await resolve(transaction.view());
    });

    // miss the first, hit it again, miss after the commit, hit past the stranger's row, and miss and keep
    //  nothing after bob's
    const counted = simulation.telemetry.spans
        .filter((span) => span.name === "test.resolve")
        .map((span) => [
            span.attributes["destack.access.cache.hits"] ?? 0,
            span.attributes["destack.access.cache.misses"] ?? "",
            span.attributes["destack.access.cache.skips"] ?? "",
        ]);
    expect(counted).toEqual([
        [0, "1 absent", ""],
        [1, "", ""],
        [0, "1 version destack__access__relationship", ""],
        [1, "", ""],
        [0, "1 touched", "1 touched"],
    ]);
});

databaseTest("keep a cached access past commits that miss its reads", async ({ fixture }) => {
    const { database, authorizer, bob, simulation } = fixture;
    const scope = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
    const insert = async (id: string, subject: Subject) =>
        await database.commit(
            async (transaction) =>
                await transaction.write({
                    table: accessRelationship,
                    before: null,
                    after: Table.complete(accessRelationship, {
                        ...Relationship.encode({
                            id: Identifier.create("relationship", fixture.environment),
                            object: node.reference("personal", id),
                            relation: "editor",
                            subject,
                            createdAt: bob.now,
                            expiresAt: null,
                        }),
                        ...Manager.values(null),
                    }),
                }),
        );
    const resolve = async () =>
        await scope.span("test.resolve", {}, async () => {
            await authorizer.resolve(database.snapshot(), "personal", bob);
        });

    // learn the log's head, then resolve before and after a stranger's relationship and bob's
    const stranger = userSubject("stranger");
    await insert("a", stranger);
    await resolve();
    await insert("b", stranger);
    await resolve();
    await insert("c", bob.subject);
    await resolve();

    // miss the first, hit past the stranger's commit, and miss once bob's touched its reads
    const counted = simulation.telemetry.spans
        .filter((span) => span.name === "test.resolve")
        .map((span) => [
            span.attributes["destack.access.cache.hits"] ?? 0,
            span.attributes["destack.access.cache.misses"] ?? "",
        ]);
    expect(counted).toEqual([
        [0, "1 absent"],
        [1, ""],
        [0, "1 version destack__access__relationship"],
    ]);
});

databaseTest("read the log once for every cached access after a commit", async ({ fixture }) => {
    // let a stranger join three times, and resolve 20 other callers after each
    const { database, authorizer, bob, simulation } = fixture;
    const callers = Array.from({ length: 20 }, (_, index) => ({
        ...bob,
        subject: userSubject(`caller-${String(index)}`),
    }));
    const reads: number[] = [];
    for (const name of ["one", "two", "three"]) {
        await database.commit(
            async (transaction) =>
                await transaction.write({
                    table: accessRelationship,
                    before: null,
                    after: Table.complete(accessRelationship, {
                        ...Relationship.encode({
                            id: Identifier.create("relationship", fixture.environment),
                            object: node.reference("personal", name),
                            relation: "editor",
                            subject: userSubject(name),
                            createdAt: bob.now,
                            expiresAt: null,
                        }),
                        ...Manager.values(null),
                    }),
                }),
        );
        const before = simulation.telemetry.spans.length;
        for (const caller of callers) {
            await authorizer.resolve(database.snapshot(), "personal", caller);
        }
        const spans = simulation.telemetry.spans.slice(before);
        reads.push(spans.filter((span) => span.name === "destack.log.read").length);
    }

    // read nothing to cache them, then once after each commit
    expect(reads).toEqual([0, 1, 1]);
});

databaseTest("decide again once the log dropped the changes since", async ({ fixture }) => {
    // let strangers join
    const { database, authorizer, bob } = fixture;
    const { clock } = fixture.environment;
    const join = async (name: string) =>
        await database.commit(
            async (transaction) =>
                await transaction.write({
                    table: accessRelationship,
                    before: null,
                    after: Table.complete(accessRelationship, {
                        ...Relationship.encode({
                            id: Identifier.create("relationship", fixture.environment),
                            object: node.reference("personal", name),
                            relation: "editor",
                            subject: userSubject(name),
                            createdAt: bob.now,
                            expiresAt: null,
                        }),
                        ...Manager.values(null),
                    }),
                }),
        );
    await join("one");

    // cache bob's access before another joins
    const before = await authorizer.resolve(database.snapshot(), "personal", bob);
    await join("two");

    // drop the log's changes, then resolve him again
    const now = clock.now();
    await database.log.compact(now + 1, now);
    await join("three");
    const after = await authorizer.resolve(database.snapshot(), "personal", bob);
    expect(after).toEqual(before);
});

databaseTest("reuse a cached access as a replica advances", async ({ fixture }) => {
    const { database, authorizer, bob, simulation } = fixture;
    const scope = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
    const advance = async (sequence: number) => {
        const key = { name: "notes", scope: "personal" };
        const reached = { log: "home", epoch: "1", sequence };
        await database.transaction((transaction) =>
            transaction
                .insert(replicaPosition)
                .values({ ...key, ...reached })
                .onConflictDoUpdate({
                    target: [replicaPosition.name, replicaPosition.scope],
                    set: reached,
                })
                .execute(),
        );
    };
    const resolve = async () =>
        await scope.span("test.resolve", {}, async () => {
            await authorizer.resolve(database.snapshot(), "personal", bob);
        });

    // resolve after each of three pages of a replica
    for (const sequence of [1, 2, 3]) {
        await advance(sequence);
        await resolve();
    }

    // miss the first alone
    const counted = simulation.telemetry.spans
        .filter((span) => span.name === "test.resolve")
        .map((span) => [
            span.attributes["destack.access.cache.hits"] ?? 0,
            span.attributes["destack.access.cache.misses"] ?? "",
        ]);
    expect(counted).toEqual([
        [0, "1 absent"],
        [1, ""],
        [1, ""],
    ]);
});

databaseTest("drop a cached access once the caller moves out of a scope", async ({ fixture }) => {
    const { database, authorizer, bob, simulation } = fixture;
    const scope = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
    const crew = { id: "crew", scope: "personal", member: bob.subject.id };
    const write = async (before: Row | null, after: Row) =>
        await database.commit(
            async (transaction) => await transaction.write({ table: teamTable, before, after }),
        );
    const within = async (snapshot: Snapshot) =>
        (await snapshot.read(teamTable).findMany({ where: { member: bob.subject.id } })).map(
            (row) => ({ ...group.reference(row.scope, row.id), relation: CONTAINED }),
        );
    const resolve = async () =>
        await scope.span("test.resolve", {}, async () => {
            const access = await authorizer.resolve(database.snapshot(), "personal", bob, {
                within,
            });

            return (access.context.placement ?? []).map((each) => each.id);
        });

    // resolve inside the crew twice, then once the crew's member moved
    await write(null, crew);
    const inside = [await resolve(), await resolve()];
    await write(crew, { ...crew, member: "nobody" });
    const moved = await resolve();

    // miss the first, hit it again with the crew, and miss once the crew's row moved
    const counted = simulation.telemetry.spans
        .filter((span) => span.name === "test.resolve")
        .map((span) => [
            span.attributes["destack.access.cache.hits"] ?? 0,
            span.attributes["destack.access.cache.misses"] ?? "",
        ]);
    expect({ inside, moved, counted }).toEqual({
        inside: [["crew"], ["crew"]],
        moved: [],
        counted: [
            [0, "1 absent"],
            [1, ""],
            [0, "1 version destack__access__example_team"],
        ],
    });
});

databaseTest("keep no access a transaction read behind a commit", async ({ fixture }) => {
    const { database, authorizer, bob } = fixture;
    const crew = { id: "crew", scope: "personal", member: bob.subject.id };
    const write = async (before: Row | null, after: Row) =>
        await database.commit(
            async (transaction) => await transaction.write({ table: teamTable, before, after }),
        );
    const within = async (snapshot: Snapshot) => {
        const row = await snapshot.read(teamTable).findFirst({ where: { id: crew.id } });

        return row?.member === bob.subject.id
            ? [{ ...group.reference(row.scope, row.id), relation: CONTAINED }]
            : [];
    };
    const placed = async (snapshot: Snapshot) =>
        (
            (await authorizer.resolve(snapshot, "personal", bob, { within })).context.placement ??
            []
        ).map((each) => each.id);

    // resolve in a transaction, which keeps the crew's row, move its member in another commit, then resolve in both
    await write(null, crew);
    const transaction = await Transaction.open(database);
    const opened = await placed(transaction.view());
    await write(crew, { ...crew, member: "nobody" });
    const behind = await placed(transaction.view());
    const head = await placed(database.snapshot());

    // expect the moved crew at the head, whatever the transaction saw
    expect({ opened, behind, head }).toEqual({
        opened: ["crew"],
        behind: ["crew"],
        head: [],
    });
});

databaseTest(
    "forget an enclosed scope's access once the parent's relationship goes",
    async ({ fixture }) => {
        // place a space below an account, and bind bob to a reader role in the account
        const { database, authorizer, bob, environment } = fixture;
        const access = new TestAccess(database, environment);
        const near = account.reference("universe", "near");
        await access.replicateScope(near, account);
        await access.replicateScope(space.reference("near", "plain"), space);
        const reader = { name: "reader", description: "", permissions: [node.permission("read")] };
        const role = await access.replicateRole(near, reader, bob.subject, 1);
        const roles = async () => {
            const below = await authorizer.descend(database.snapshot(), "near", ["plain"], bob);

            return present(below.get("plain"), "plain").bindings.map((binding) => binding.roleId);
        };

        // descend twice, then once the account's binding went
        const bound = [await roles(), await roles()];
        await database.transaction(
            async (transaction) =>
                await transaction
                    .delete(accessRelationship)
                    .where(eq(accessRelationship.roleId, schema.identifier("role").parse(role))),
        );
        const unbound = await roles();

        // bind the role in the space while bound, and forget it once unbound
        expect({ bound, unbound }).toEqual({ bound: [[role], [role]], unbound: [] });
    },
);

databaseTest("decide again once a caller loses a role on the scope", async ({ fixture }) => {
    // let bob read every node of a space by a role
    const { database, authorizer, bob, environment } = fixture;
    const access = new TestAccess(database, environment);
    const reader = { name: "reader", description: "", permissions: [node.permission("read")] };
    const place = space.reference("account-1", "personal");
    const role = await access.replicateRole(place, reader, bob.subject, 1);
    const target = node.reference("personal", "a");
    const isAllowed = async () => {
        const snapshot = database.snapshot();
        const resolved = await authorizer.resolve(snapshot, "personal", bob);
        const asked = node.permission("read");

        return (await authorizer.check(snapshot, asked, target, resolved)).isAllowed;
    };

    // decide it twice, then once the role went
    const bound = [await isAllowed(), await isAllowed()];
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.roleId, schema.identifier("role").parse(role))),
    );
    expect({ bound, unbound: await isAllowed() }).toEqual({
        bound: [true, true],
        unbound: false,
    });
});

/** Robots, which an app may add to the members of crews. */
const robotOf = (crew: Policy | undefined) =>
    new Policy(module1.package, {
        name: "robot",
        permissions: {},
        ...(crew === undefined ? {} : { contributes: [{ policy: crew, relation: "member" }] }),
    });

/** Serve crews with some kinds of member, and plans that a crew's members read. */
function serveCrews(options: {
    /** The kinds of member the crews name. */
    readonly members: readonly Policy[];
    /** Whether the app that adds robots to them is here. */
    readonly hasRobots: boolean;
}) {
    // declare the crews and the plans over two tables
    const { members, hasRobots } = options;
    const crew = new Policy(module1.package, {
        name: "crew",
        relations: { member: { subjects: members, open: true, grantedBy: null } },
        permissions: { read: relation("member") },
    });
    const plan = new Policy(module1.package, {
        name: "plan",
        relations: { crew: { subjects: ["crew#member"] } },
        permissions: { read: relation("crew") },
    });
    const stored = { id: "id", scope: "scope", attributes: {}, relations: {} };
    const authorizer = new Authorizer(
        [...policies, crew, plan, ...(hasRobots ? [robotOf(crew)] : [])],
        [
            ...mappings,
            { policy: crew, table: teamTable, ...stored },
            { policy: plan, table: item, ...stored },
        ],
    );

    return { authorizer, crew, plan };
}

databaseTest(
    "count a stored relationship while its relation names its subject's kind",
    async ({ fixture }) => {
        // store a person and a robot as members of a crew that reads a plan
        const { database, authorizer: unaware, environment, bob } = fixture;
        const [dora, robot] = [userSubject("dora"), robotOf(undefined).reference("personal", "r")];
        const wide = serveCrews({ members: [principal.user], hasRobots: true });
        const crew = wide.crew.reference("personal", "crew");
        const plan = wide.plan.reference("personal", "a");
        await database
            .insert(teamTable)
            .values({ id: crew.id, scope: "personal", member: "nobody" });
        const access = new TestAccess(database, environment);
        await access.replicateRelationship(crew, "member", dora, 1);
        await access.replicateRelationship(crew, "member", robot, 1);
        await access.replicateRelationship(plan, "crew", { ...crew, relation: "member" }, 1);

        // decide the crew and the plan by a check, a list and for the subject alone
        const snapshot = database.snapshot();
        const answers = async (served: ReturnType<typeof serveCrews>, subject: Subject) => {
            const { authorizer } = served;
            const context = AccessContext.of(Caller.of(subject), bob.now);
            const resolved = await authorizer.resolve(snapshot, "personal", context);
            const read = async (target: ObjectReference, policy: Policy, table: Table) => {
                const asked = policy.permission("read");

                return [
                    (await authorizer.check(snapshot, asked, target, resolved)).isAllowed,
                    await isListed(authorizer, snapshot, asked, resolved, table, target.id),
                    await authorizer.permits(snapshot, subject, asked, target, bob.now),
                ];
            };

            return [
                ...(await read(crew, served.crew, teamTable)),
                ...(await read(plan, served.plan, item)),
                await authorizer.isRelatedIn(snapshot, "personal", resolved),
            ];
        };
        const narrow = serveCrews({ members: [principal.machine], hasRobots: true });
        const removed = serveCrews({ members: [principal.user], hasRobots: false });
        expect({
            wide: [await answers(wide, dora), await answers(wide, robot)],
            narrow: [await answers(narrow, dora), await answers(narrow, robot)],
            removed: [await answers(removed, dora), await answers(removed, robot)],
        }).toEqual({
            wide: [Array(7).fill(true), Array(7).fill(true)],
            narrow: [Array(7).fill(false), Array(7).fill(true)],
            removed: [Array(7).fill(true), Array(7).fill(false)],
        });

        // relate a person to the scope while the app of the crews is not served yet
        const resolved = await unaware.resolve(
            snapshot,
            "personal",
            AccessContext.of(Caller.of(dora), bob.now),
        );
        expect(await unaware.isRelatedIn(snapshot, "personal", resolved)).toBe(true);
    },
);

databaseTest("decide again once a caller leaves a crew", async ({ fixture }) => {
    // let the members of the crew in a plan's field read the plan
    const { database, bob, environment } = fixture;
    const crew = new Policy(module1.package, {
        name: "crew",
        relations: { member: { subjects: [principal.user] } },
        permissions: { read: none() },
    });
    const plan = new Policy(module1.package, {
        name: "plan",
        relations: { crew: { subjects: ["crew#member"], grantedBy: null } },
        permissions: { read: relation("crew") },
    });
    const mapping: TableMapping = {
        policy: plan,
        table: teamTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { crew: { column: "member" } },
    };
    const authorizer = new Authorizer([...policies, crew, plan], [...mappings, mapping]);
    const target = plan.reference("personal", "plan");
    await database.insert(teamTable).values({ id: "plan", scope: "personal", member: "crew" });
    const access = new TestAccess(database, environment);
    const object = crew.reference("personal", "crew");
    const id = await access.replicateRelationship(object, "member", bob.subject, 1);
    const isAllowed = async () => {
        const snapshot = database.snapshot();
        const resolved = await authorizer.resolve(snapshot, "personal", bob);
        const asked = plan.permission("read");

        return (await authorizer.check(snapshot, asked, target, resolved)).isAllowed;
    };

    // decide it twice, then once bob left
    const joined = [await isAllowed(), await isAllowed()];
    await database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, id)),
    );
    expect({ joined, left: await isAllowed() }).toEqual({ joined: [true, true], left: false });
});

databaseTest(
    "keep accesses that read the caller's scopes apart from given ones",
    async ({ fixture }) => {
        const { database, authorizer, bob } = fixture;
        const crew = { id: "crew", scope: "personal", member: bob.subject.id };
        await database.commit(
            async (transaction) =>
                await transaction.write({ table: teamTable, before: null, after: crew }),
        );
        const within = async (snapshot: Snapshot) =>
            (await snapshot.read(teamTable).findMany({ where: { member: bob.subject.id } })).map(
                (row) => ({ ...group.reference(row.scope, row.id), relation: CONTAINED }),
            );
        const placed = async (options: ResolveOptions) =>
            (
                (await authorizer.resolve(database.snapshot(), "personal", bob, options)).context
                    .placement ?? []
            ).map((each) => each.id);

        // resolve reading the caller's scopes, then with none given, then reading them again
        const read = await placed({ within });
        const given = await placed({});
        const again = await placed({ within });

        // expect the crew only where the resolution read it, cached or not
        expect({ read, given, again }).toEqual({ read: ["crew"], given: [], again: ["crew"] });
    },
);

test("resolve policies by prefix", async () => {
    // read the cell and entity policies by identifiers of theirs
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const authorizer = new Authorizer(policies, mappings);
    const found = [Identifier.create("cell", world), Identifier.create("entity", world)];
    const unknown = Identifier.create("sloth", world);
    const shared = Identifier.create("group", world);

    // find each identifier's type, and refuse one of no registered type and one two packages share
    expect(found.map((id) => authorizer.schema.policyOf(id))).toEqual([cell, entity]);
    expect(() => authorizer.schema.policyOf(unknown)).toThrow(
        AccessError.of("DECLARATION_BROKEN", `type for identifier '${unknown}' not found`),
    );
    expect(() => authorizer.schema.policyOf(shared)).toThrow(
        AccessError.of(
            "DECLARATION_BROKEN",
            `several known types have identifiers like '${shared}'`,
        ),
    );
});

test("follow the nearest scope", () => {
    // relate badges to the account or space they live in
    const badge = badgePolicy([account, space]);
    const authorizer = new Authorizer([...policies, badge], mappings);
    const reading = {
        kind: "through",
        relation: "scope",
        permission: "read",
        transitive: false,
    } as const;

    // take the space below its account, the account alone, and refuse a group as a scope
    expect([
        authorizer.schema
            .enclosingTypes(badge, reading, [chainLink(space), chainLink(account)])
            .map((type) => type.type),
        authorizer.schema
            .enclosingTypes(badge, reading, [chainLink(account)])
            .map((type) => type.type),
    ]).toEqual([["space"], ["account"]]);
    expect(() => new Authorizer([...policies, badgePolicy([account, group])], mappings)).toThrow(
        AccessError.of(
            "DECLARATION_BROKEN",
            "'badge.scope' is a scope relation: it accepts scope types only",
        ),
    );
});

test("read the sources of nested unions", () => {
    // derive a leaf's read from its parent, inside a nested union
    const leaf = new Policy(module1.package, {
        name: "leaf",
        relations: {
            parent: { subjects: [node], grantedBy: null },
            owner: { subjects: [principal.user] },
        },
        permissions: {
            read: union(through("parent", "read"), relation("owner")),
            write: relation("owner"),
        },
        reserved: ["write"],
    });
    const mapping: TableMapping = {
        policy: leaf,
        table: item,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { parent: { column: "parent" }, owner: { column: "owner", scope: "universe" } },
    };
    const authorizer = new Authorizer([...policies, leaf], [...mappings, mapping]);

    // expect the parent's read and the leaf's write
    expect(authorizer.schema.sources(leaf.permission("read"))).toEqual([
        { permission: "read", relation: "parent" },
        { permission: "write" },
    ]);
});

test("read the source of one actor's permission through a parent", () => {
    // let the owner write their own leaf where they may read its parent
    const leaf = new Policy(module1.package, {
        name: "leaf",
        relations: {
            parent: { subjects: [node], grantedBy: null },
            owner: { subjects: [principal.user] },
        },
        permissions: {
            read: through("parent", "read"),
            write: intersection(relation("owner"), through("parent", "read")),
        },
        reserved: ["write"],
    });
    const mapping: TableMapping = {
        policy: leaf,
        table: item,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { parent: { column: "parent" }, owner: { column: "owner", scope: "universe" } },
    };
    const authorizer = new Authorizer([...policies, leaf], [...mappings, mapping]);

    // expect the parent's read, as a grant giving it gives the owner's write
    expect(authorizer.schema.sources(leaf.permission("write"))).toEqual([
        { permission: "read", relation: "parent" },
    ]);
});

test("refuse unreserved permissions of one actor on the row", () => {
    // refuse the owner alone, inside an intersection, and through a reserved permission, all at once
    const owner = relation("owner");
    const parent = through("parent", "write");
    expect(declareLeaf({ read: owner, write: intersection(owner, parent) }, [])).toThrow(
        refusedActor(
            ...["read", "write", "list", "create", "delete"].map(
                (name) => `leaf.${name} through owner`,
            ),
        ),
    );

    expect(
        declareLeaf({ write: owner, edit: intersection(permission("write"), parent) }, ["write"]),
    ).toThrow(refusedActor("leaf.edit through owner"));

    // refuse the readers and granters of a referenced object
    const share = new Policy(module1.package, {
        name: "share",
        permissions: { see: readersOf("object"), grant: grantersOf("object") },
    });
    const mapping: TableMapping = {
        policy: share,
        table: accessRelationship,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
        references: {
            object: {
                packageId: "objectPackageId",
                type: "objectType",
                scope: "objectScope",
                id: "objectId",
            },
        },
    };
    expect(() => new Authorizer([...policies, share], [...mappings, mapping])).toThrow(
        refusedActor("share.see through object", "share.grant through object"),
    );

    // allow them reserved, a reserved one's alias, and a union a chain also reaches
    expect(declareLeaf({ read: owner }, ["read"])).not.toThrow();
    expect(declareLeaf({ write: owner, edit: permission("write") }, ["write"])).not.toThrow();
    expect(declareLeaf({ read: union(owner, through("parent", "read")) }, [])).not.toThrow();
});

test("list read-through scope types", () => {
    // read badges through the space they live in, and nodes on their own
    const badge = badgePolicy([space]);
    const authorizer = new Authorizer([...policies, badge], mappings);

    // expect a badge read in its scope and one out, and a node's edit in its scope alone
    expect([
        authorizer.schema.path(badge.permission("read")),
        authorizer.schema.path(node.permission("write")),
    ]).toEqual([[[], []], [[]]]);
});

test("skip permissions another store declares", () => {
    // read the list permission of installations, which the installation package declares
    const authorizer = new Authorizer(policies, mappings);
    const listing = { ...principal.installation.typeReference, name: "list" };

    // expect no path past its own scope and no chain sets, as the principal here declares none
    expect({
        isDeclared: authorizer.schema.declares(listing),
        path: authorizer.schema.path(listing),
        chain: authorizer.schema.chainSets(listing),
    }).toEqual({ isDeclared: false, path: [[]], chain: [] });
});

test("refuse an undeclared permission", async () => {
    // store an article in alice's space, which bob views
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "undeclared",
            tables: [...accessTables, articles, photos, remarks],
        }),
        { environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const authorizer = new Authorizer([space, article, photo, remark], typeMappings);
    const personal = space.reference(Scope.universe.id, "personal");
    const recorded = new TestAccess(database, environment);
    await recorded.replicateScope(personal, space);
    await database.insert(articles).values([{ id: "a1", scope: "personal", owner: "carol" }]);
    const roles = { alice: OWNER_ROLE.id, bob: Role.VIEWER.id };
    for (const person of ["alice", "bob"] as const) {
        await recorded.relate({
            id: Identifier.create("relationship", environment),
            object: personal,
            role: roles[person],
            subject: user(person),
            createdAt: 0,
            expiresAt: null,
        });
    }

    // ask for reactions, which articles do not have
    const react = { ...article.typeReference, name: "react" };
    const snapshot = database.snapshot();
    const stored = await database.select().from(articles);
    const reference = article.reference("personal", "a1");
    const failures: Record<string, unknown> = {};
    for (const person of ["alice", "bob"] as const) {
        const context = AccessContext.of(Caller.of(user(person)), 1000);
        const access = await authorizer.resolve(snapshot, "personal", context);
        failures[person] = [
            await refusal(authorizer.check(snapshot, react, reference, access)),
            await refusal(authorizer.checkRows(snapshot, react, access, stored)),
            await refusal(authorizer.candidates(snapshot, [react], access, "some")),
            await refusal(authorizer.candidates(snapshot, [react], access, "all")),
        ];
    }

    // expect one refusal from each, with both names
    const { id, version } = module1.package;
    const refused = [
        "INTERNAL_SERVER_ERROR",
        "DECLARATION_BROKEN",
        `unknown permission: 'article.react' of package '${id}' at '${version}'`,
    ];
    const all = [refused, refused, refused, refused];
    expect(failures).toEqual({ alice: all, bob: all });
});

databaseTest("remove a space's delegated grants when the space goes", async ({ fixture }) => {
    const { database, authorizer, alice, environment } = fixture;

    // store alice's personal scope, where her grants live
    await database.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values(
                Table.complete(Scope.table, {
                    scope: "alice",
                    parent: Scope.universe.id,
                    partition: Scope.universe.id,
                    packageId: ACCESS_PACKAGE_ID,
                    type: principal.user.name,
                    ancestors: [],
                }),
            ),
    );

    // grant editing to an installation of each of two spaces
    const grant = (spaceId: string) =>
        Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Grant.create(
                    scopeOf("alice"),
                    Identifier.create("grant", environment),
                    {
                        delegate: principal.installation.reference(spaceId, "assistant"),
                        permissions: [editing("a")],
                        expiresAt: 2000,
                    },
                    authorization,
                ),
        );
    await grant("space-gone");
    await grant("space-remaining");
    const [gone] = await database
        .select()
        .from(accessGrant)
        .where(eq(accessGrant.delegateScope, "space-gone"));

    // keep the grant while it is the row of a replica, which only its home ends
    const row = present(gone, "the grant to the first space's installation");
    const copy = {
        name: "durable",
        scope: Scope.universe.id,
        table: accessGrant[TABLE].sqlName,
        key: Key.name(accessGrant, row),
        concealed: [],
    };
    const cascade = () =>
        database.commit((transaction) =>
            authorizer.cascade(
                transaction,
                principal.space.reference(Scope.universe.id, "space-gone"),
            ),
        );
    await database.transaction((transaction) =>
        transaction.insert(replicaKey).values(copy).execute(),
    );
    await cascade();
    const kept = await database
        .select({ delegateScope: accessGrant.delegateScope })
        .from(accessGrant)
        .orderBy(asc(accessGrant.delegateScope));
    expect(kept).toEqual([{ delegateScope: "space-gone" }, { delegateScope: "space-remaining" }]);

    // remove the first space at the home of the grants
    await database.transaction((transaction) =>
        transaction.delete(replicaKey).where(eq(replicaKey.key, copy.key)).execute(),
    );
    await cascade();

    // leave only the grant to the remaining space's installation
    const remaining = await database
        .select({ delegateScope: accessGrant.delegateScope })
        .from(accessGrant);
    expect(remaining).toEqual([{ delegateScope: "space-remaining" }]);
});

test("end the relationships of a removed subject and its sets", async () => {
    await using simulation = testSimulation();
    const { database, authorizer, environment, close } = await openFixture(
        Scope.universe.id,
        simulation,
    );
    await using _closing = { [Symbol.asyncDispose]: close };

    // give the members of two groups a role on a space, and one group itself
    const access = new TestAccess(database, environment);
    const object = principal.space.reference(Scope.universe.id, "space");
    const gone = principal.group.reference("account", "group-gone");
    const kept = principal.group.reference("account", "group-kept");
    const members = [gone, kept].map((each) => ({ ...each, relation: "member" }));
    for (const subject of [gone, ...members]) {
        await access.relate({
            id: Identifier.create("relationship", environment),
            object,
            role: VIEWER_ROLE.id,
            subject,
            createdAt: 0,
            expiresAt: null,
        });
    }

    // remove the first group
    await database.commit((transaction) => authorizer.cascade(transaction, gone));

    // leave only the other group's members
    const remaining = await database
        .select({ id: accessRelationship.subjectId, set: accessRelationship.subjectRelation })
        .from(accessRelationship)
        .where(eq(accessRelationship.subjectType, principal.group.name));
    expect(remaining).toEqual([{ id: "group-kept", set: "member" }]);
});

test("merge a grant into the live one", async () => {
    await using simulation = testSimulation();
    const { database, authorizer, alice, environment, close } = await openFixture(
        Scope.universe.id,
        simulation,
    );
    await using _closing = { [Symbol.asyncDispose]: close };

    // store alice's personal scope, where her grants live
    await database.transaction(
        async (transaction) =>
            await transaction.insert(Scope.table).values(
                Table.complete(Scope.table, {
                    scope: "alice",
                    parent: Scope.universe.id,
                    partition: Scope.universe.id,
                    packageId: ACCESS_PACKAGE_ID,
                    type: principal.user.name,
                    ancestors: [],
                }),
            ),
    );

    // write a grant to one installation as alice, by action
    const delegate = principal.installation.reference("space", "assistant");
    const write = (action: "create" | "merge", objectIds: readonly string[], expiresAt?: number) =>
        Authorization.run(
            authorizer,
            database,
            () => ({ ...alice, now: environment.clock.now() }),
            environment,
            (authorization) =>
                Grant[action](
                    scopeOf("alice"),
                    Identifier.create("grant", environment),
                    {
                        delegate,
                        permissions: objectIds.map(editing),
                        ...(expiresAt === undefined ? {} : { expiresAt }),
                    },
                    authorization,
                ),
        );

    // merge into a live grant, merge what it gives, then replace it
    const first = await write("create", ["a"]);
    const merged = await write("merge", ["b"]);
    const given = await write("merge", ["a"]);
    const replaced = await write("create", ["c"]);

    // merge into a lapsed grant
    const lapsing = await write("create", ["d"], environment.clock.now() + 1);
    await simulation.jump(simulation.clock.now() + 2);
    const fresh = await write("merge", ["e"]);

    // expect the union under the first grant's id
    expect({
        merged: objectIdsOf(merged),
        given: [given.id === merged.id, objectIdsOf(given)],
        replaced: objectIdsOf(replaced),
        fresh: [fresh.id === lapsing.id, objectIdsOf(fresh)],
        first: first.id === merged.id,
    }).toEqual({
        merged: ["a", "b"],
        given: [true, ["a", "b"]],
        replaced: ["c"],
        fresh: [false, ["e"]],
        first: true,
    });
});

/** List the objects a grant's permissions reach. */
function objectIdsOf(grant: Grant) {
    return grant.permissions.map((entry) => entry.objectId);
}

/** Give editing one node of the personal scope. */
function editing(objectId: string) {
    return { permission: node.permission("write"), scope: "personal", objectId };
}

/** Reference a user's personal scope. */
function scopeOf(id: string) {
    return principal.user.reference(Scope.universe.id, id);
}

/** Read how a promise settles: resolved, or its access error's code and message. */
async function outcome(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;

        return "resolved";
    } catch (error) {
        if (!AccessError.is(error)) {
            throw error;
        }

        return `${error.reason}: ${error.message}`;
    }
}

databaseTest("update inherited permissions when notes move or disappear", async ({ fixture }) => {
    const { database, authorizer, alice, bob, environment } = fixture;

    // share the root and its descendants while retaining the direct grant on b
    await Authorization.run(
        authorizer,
        database,
        () => alice,
        environment,
        (authorization) =>
            Relationship.grant(
                {
                    object: node.reference("personal", "a"),
                    relation: "subtree-editor",
                    subject: userSubject("bob"),
                },
                authorization,
            ),
    );
    await expectEditable(database, authorizer, node, bob, ["a", "b", "c"]);

    // detach b: its direct grant remains, but c loses inherited root access
    await database.transaction(
        async (transaction) =>
            await transaction.update(item).set({ parent: null }).where(eq(item.id, "b")),
    );
    await expectEditable(database, authorizer, node, bob, ["a", "b"]);

    // reattach b and restore access through the same parent relationship
    await database.transaction(
        async (transaction) =>
            await transaction.update(item).set({ parent: "a" }).where(eq(item.id, "b")),
    );
    await expectEditable(database, authorizer, node, bob, ["a", "b", "c"]);

    // remove the leaf and restrict edits to the remaining records
    await database.transaction(
        async (transaction) => await transaction.delete(item).where(eq(item.id, "c")),
    );
    await expectEditable(database, authorizer, node, bob, ["a", "b"]);
});

databaseTest("list the rows a role gives a permission on", async ({ fixture }) => {
    const { database, authorizer, environment } = fixture;
    const carol = userSubject("carol");

    // define a role reading notes in the personal space
    const scopes = new TestAccess(database, environment);
    const role = await scopes.replicateRole(
        space.reference("account-1", "personal"),
        { name: "reader", description: "Reads notes", permissions: [node.permission("read")] },
        userSubject("nobody"),
    );

    // give it to carol on the root note
    const row = Relationship.encode({
        id: Identifier.create("relationship", environment),
        object: node.reference("personal", "a"),
        role,
        subject: carol,
        createdAt: 0,
        expiresAt: null,
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(accessRelationship)
                .values(
                    Table.completeRow(accessRelationship, Table.values(accessRelationship, row)),
                ),
    );

    // read the candidates of each permission, before deciding each row
    const snapshot = database.snapshot();
    const access = await authorizer.resolve(
        snapshot,
        "personal",
        AccessContext.of(Caller.of(carol), TEST_START),
    );
    const candidates = async (name: "read" | "write") => {
        const where = await new Lookup(authorizer, snapshot, access).candidates(
            [node.permission(name)],
            "some",
            { source: item },
        );
        const found = await database
            .select({ id: item.id })
            .from(item)
            .where(where)
            .orderBy(asc(item.id));

        return found.map((each) => each.id);
    };

    // decide each row of the space apart
    const items = await database.select().from(item).orderBy(asc(item.id));
    const local = items.filter((each) => each.scope === "personal");
    const { permitted } = await authorizer.checkRows(
        snapshot,
        node.permission("read"),
        access,
        local,
    );
    const decided = local.filter((_row, position) => permitted.has(position)).map(({ id }) => id);

    // allow the root alone, its descendants taking no role from it here
    expect({
        read: await candidates("read"),
        decided,
        write: await candidates("write"),
    }).toEqual({ read: ["a", "b", "c"], decided: ["a"], write: ["a", "b", "c"] });
});

databaseTest(
    "end a caller's access at the moment a relationship its listings read expires",
    async ({ fixture }) => {
        const { database, authorizer, alice, bob, environment } = fixture;

        // let bob view c until 1500
        await Authorization.run(
            authorizer,
            database,
            () => alice,
            environment,
            (authorization) =>
                Relationship.grant(
                    {
                        object: node.reference("personal", "c"),
                        relation: "viewer",
                        subject: userSubject("bob"),
                        expiresAt: 1500,
                    },
                    authorization,
                ),
        );

        // list b and c until the expiry, and only b from then on
        const listed = async (now: number) => {
            const access = await authorizer.resolve(database.snapshot(), "personal", {
                ...bob,
                now,
            });
            const read = (
                await listRows(
                    authorizer,
                    database.snapshot(),
                    node.permission("read"),
                    access,
                    item,
                )
            ).map((row) => ({ id: row["id"] }));

            return {
                until: access.until,
                expiredAt: access.expiredAt,
                read: read.map((row) => row.id),
            };
        };
        expect([await listed(1000), await listed(1500)]).toEqual([
            { until: 1500, expiredAt: undefined, read: ["b", "c"] },
            { until: undefined, expiredAt: 1500, read: ["b"] },
        ]);
    },
);

databaseTest("evaluate more rows than one query may bind", async ({ fixture }) => {
    const { database, authorizer, alice } = fixture;

    // present thousands of copies of alice's notes, beyond one query's parameter limit
    const copies = Array.from({ length: 4000 }, (_, position) => ({
        ...nth(rows, position % 3),
        id: `copy-${position}`,
    }));
    const access = await authorizer.resolve(database.snapshot(), "personal", {
        ...alice,
        attributes: {
            "first-row": 1,
            "last-row": 3,
            "first-column": 1,
            "last-column": 1,
        },
    });
    const permitted = await authorizer.checkRows(
        database.snapshot(),
        cell.permission("write"),
        access,
        copies,
    );

    // permit editing every copy of the two unlocked cells of alice
    expect(permitted.permitted.size).toBe(copies.filter((copy) => copy.locked === 0).length);
});

/** Link an object to anyone presenting a fresh secret, as a client creates a share link. */
async function link(
    request: {
        readonly object: ObjectReference;
        readonly relation: string;
        readonly expiresAt?: number;
    },
    authorization: Authorization,
): Promise<{ readonly id: string; readonly secret: string }> {
    const secret = await LinkSecret.create(authorization.environment);
    const granted = await Relationship.grant(
        { ...request, subject: anyone.reference("*", "*"), link: secret },
        authorization,
    );

    return { id: granted.id, secret: secret.secret };
}

/** Require the nodes of a type a context may edit to be exactly the expected ones. */
async function expectEditable(
    database: DatabaseConnection,
    authorizer: Authorizer,
    type: Policy,
    context: AccessContext,
    expected: readonly string[],
): Promise<void> {
    const selected = (
        await listRows(
            authorizer,
            database.snapshot(),
            type.permission("write"),
            await authorizer.resolve(database.snapshot(), "personal", context),
            item,
        )
    ).map((row) => ({ id: row["id"] }));
    expect(selected.map((row) => row.id)).toEqual(expected);
}

/** Declare badges reading through the scope types they live in. */
function badgePolicy(scopes: readonly Policy[]): Policy {
    return new Policy(module1.package, {
        name: "badge",
        relations: { scope: { subjects: [...scopes], grantedBy: null, isScope: true } },
        permissions: { read: through("scope", "read") },
    });
}

/** Reference a scope type as a chain link has it. */
function chainLink(type: Policy) {
    return { packageId: type.definition.packageId, type: type.name };
}

test("refuse field-decided role bindings", () => {
    // declare workspaces with tuple members and a lead stored in a column
    const workspace = new Policy(module1.package, {
        name: "workspace",
        relations: { member: { subjects: [principal.user] }, lead: { subjects: [principal.user] } },
        permissions: { join: relation("member"), lead: relation("lead") },
        reserved: ["lead"],
        scope: true,
    });
    const table = defineTable("example_workspace", {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        lead: text("lead").notNull(),
    });
    const authorizer = new Authorizer(
        [workspace],
        [
            {
                policy: workspace,
                table,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { lead: { column: "lead", scope: "universe" } },
            },
        ],
    );

    // bind to the members, and refuse the lead
    const bind = (name: string) => () =>
        authorizer.validate(
            {
                object: workspace.reference("universe", "w"),
                role: "role-1",
                subject: { ...workspace.reference("universe", "w"), relation: name },
            },
            0,
        );
    expect(bind("member")).not.toThrow();
    expect(bind("lead")).toThrow(
        AccessError.of(
            "ROLE_SUBJECT_DENIED",
            "subject 'workspace#lead' is forbidden: roles bind to subject sets and scope relations",
        ),
    );
});

test("refuse a relation the type does not declare", () => {
    const workspace = new Policy(module1.package, {
        name: "workspace",
        relations: { member: { subjects: [principal.user] } },
        permissions: { join: relation("member") },
        scope: true,
    });
    const authorizer = new Authorizer([workspace], []);

    // relate a user by a relation the workspace lacks
    const relateGuest = () =>
        authorizer.validate(
            {
                object: workspace.reference("universe", "w"),
                relation: "guest",
                subject: principal.user.reference("universe", "u"),
            },
            0,
        );
    expect(relateGuest).toThrow(
        AccessError.of(
            "RELATIONSHIP_INVALID",
            "relationship is invalid: 'workspace' has no relation 'guest'",
        ),
    );
});

databaseTest(
    "refuse sharing with a group outside the object's scope chain",
    async ({ fixture }) => {
        const { database, authorizer, alice, environment } = fixture;
        const share = (scope: string) =>
            Authorization.run(
                authorizer,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "c"),
                            relation: "viewer",
                            subject: { ...group.reference(scope, "g"), relation: "member" },
                        },
                        authorization,
                    ),
            );

        // share with a group of the node's scope, refusing another account's, also as a first subject
        await share("personal");
        const create = () =>
            Authorization.run(
                authorizer,
                database,
                () => alice,
                environment,
                (authorization) =>
                    authorization.create(node.reference("personal", "z"), {
                        relationships: [
                            {
                                relation: "viewer",
                                subject: {
                                    ...group.reference("account-2", "g"),
                                    relation: "member",
                                },
                            },
                        ],
                    }),
            );
        const refused = AccessError.of(
            "SUBJECT_OUTSIDE_CHAIN_DENIED",
            "subject 'group#member' in 'account-2' is forbidden: outside the scope chain of 'personal'",
        );
        await expect(share("account-2")).rejects.toEqual(refused);
        await expect(create()).rejects.toEqual(refused);
    },
);

test("refuse endless subject sets", () => {
    // declare teams stored at the universe whose members may be teams
    const team = new Policy(module1.package, {
        name: "crew",
        relations: { member: { subjects: [principal.user, "crew#member"] } },
        permissions: { join: relation("member") },
    });
    const table = defineTable("example_crew", { id: text("id").primaryKey() });
    const declare = () =>
        new Authorizer([team], [{ policy: team, table, id: "id", attributes: {}, relations: {} }]);

    // refuse the declaration, listing the cycle
    expect(declare).toThrow(
        AccessError.of(
            "DECLARATION_BROKEN",
            "universe subject sets nest in a cycle: 'crew -> crew'",
        ),
    );
});

/** Clubs stored as scopes elsewhere, joined by their members and visited while open. */
const club = new Policy(module4.package, {
    name: "club",
    attributes: { open: "number" },
    relations: { member: { subjects: [principal.user] } },
    permissions: { join: relation("member"), visit: resource({ open: 1 }) },
    scope: true,
});

/** The clubs' table, which a database may have without storing a given club's row. */
const clubTable = defineTable("example_club", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    open: integer("open").notNull(),
});

/** The club stored elsewhere. */
const chess = club.reference("universe", "chess");

/** Carol, a signed-in user. */
const carol = principal.user.reference("universe", "carol");

test("decide by ancestry row", async () => {
    // store the access tables alone with the club's ancestry row, so clubs map onto the ancestry
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(accessTables, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const authorizer = new Authorizer([club], []);
    await new TestAccess(storage.database, environment).replicateScope(chess, club);

    // decide for a caller with the signed set of the club's members, and for one without it
    expect({
        member: await decide(authorizer, storage.database, [
            carol,
            { ...chess, relation: "member" },
        ]),
        stranger: await decide(authorizer, storage.database, [carol]),
    }).toEqual({
        member: { join: true, visit: false },
        stranger: { join: false, visit: false },
    });
});

test("decide by row or signed sets", async () => {
    // add the clubs' table, empty, beside the access tables
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create([...accessTables, clubTable], {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const mapping: TableMapping = {
        policy: club,
        table: clubTable,
        id: "id",
        scope: "scope",
        attributes: { open: "open" },
        relations: {},
    };
    const authorizer = new Authorizer([club], [mapping]);

    // let a member's signed set decide joining while this database stores no row of the club, refusing terms on its attributes
    const member = [carol, { ...chess, relation: "member" }];
    expect(await decide(authorizer, storage.database, member)).toEqual({
        join: true,
        visit: false,
    });
    await new TestAccess(storage.database, environment).replicateScope(chess, club);

    // decide for a caller with the signed set of the club's members, and for one without it
    expect({
        member: await decide(authorizer, storage.database, [
            carol,
            { ...chess, relation: "member" },
        ]),
        stranger: await decide(authorizer, storage.database, [carol]),
    }).toEqual({
        member: { join: true, visit: false },
        stranger: { join: false, visit: false },
    });

    // decide on the club's row once this database stores it, open and visited by anyone
    await storage.database.insert(clubTable).values({ id: "chess", scope: "universe", open: 1 });
    expect(await decide(authorizer, storage.database, [carol])).toEqual({
        join: false,
        visit: true,
    });
});

test("list permissions of clubs with and without a row", async () => {
    // store the row of one of two clubs, both with their ancestry
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create([...accessTables, clubTable], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const mapping: TableMapping = {
        policy: club,
        table: clubTable,
        id: "id",
        scope: "scope",
        attributes: { open: "open" },
        relations: {},
    };
    const authorizer = new Authorizer([club], [mapping]);
    const go = club.reference("universe", "go");
    const access = new TestAccess(storage.database, environment);
    await access.replicateScope(chess, club);
    await access.replicateScope(go, club);
    await access.replicateRelationship(chess, "member", carol, 0);
    await storage.database.insert(clubTable).values({ id: "go", scope: "universe", open: 1 });

    // decide the permissions of both clubs and of a missing one, together and each alone
    const snapshot = storage.database.snapshot();
    const caller = AccessContext.of(Caller.of(carol), 1000);
    const resolved = await authorizer.resolve(snapshot, "universe", caller);
    const permissions = [club.permission("join"), club.permission("visit")];
    const missing = club.reference("universe", "bridge");
    const targets = [chess, go, missing] as const;
    const together = await Promise.all(
        targets.map(async (target) => {
            const granted = await authorizer.granted(snapshot, permissions, target, resolved);

            return granted.map(({ name }) => name);
        }),
    );
    const alone = await Promise.all(
        targets.map(async (target) => {
            const decisions = await Promise.all(
                permissions.map((each) => authorizer.check(snapshot, each, target, resolved)),
            );

            return permissions
                .filter((_each, index) => decisions[index]?.isAllowed === true)
                .map(({ name }) => name);
        }),
    );
    expect({ together, alone }).toEqual({
        together: [["join"], ["visit"], []],
        alone: [["join"], ["visit"], []],
    });
});

/** Decide a caller's join and visit on the chess club, in memory and in SQL. */
async function decide(
    authorizer: Authorizer,
    database: DatabaseConnection,
    subjects: readonly (Subject | ObjectReference)[],
) {
    // resolve the caller at the universe
    const snapshot = database.snapshot();
    const [subject, ...groups] = subjects;
    const access = await authorizer.resolve(snapshot, "universe", {
        grants: [],
        permissions: [],
        subject: present(subject, "the caller"),
        actors: [],
        groups,
        contacts: [],
        linkSecrets: [],
        now: 1000,
        attributes: {},
    });

    // decide each permission by the club's tuple tree, which lists no row of a scope stored elsewhere
    const both = async (name: "join" | "visit") =>
        (await authorizer.check(snapshot, club.permission(name), chess, access)).isAllowed;

    return { join: await both("join"), visit: await both("visit") };
}

/** Remarks attached to any object, read by whoever reads their parent. */
const remark = new Policy(module1.package, {
    name: "remark",
    relations: { parent: { subjects: [], open: true, grantedBy: null } },
    permissions: { read: through("parent", "read") },
});

/** Articles with remarks that their owner reads. */
const article = new Policy(module1.package, {
    name: "article",
    relations: { owner: { subjects: [principal.user], grantedBy: null } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
    contributes: [{ policy: remark, relation: "parent" }],
});

/** Photos that their owner reads, remarked on without contributing to the remarks' parent. */
const photo = new Policy(module1.package, {
    name: "photo",
    relations: { owner: { subjects: [principal.user], grantedBy: null } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
});

/** The rows of a host type with an owner. */
function hostTable(name: string) {
    return defineTable(name, {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        owner: text("owner").notNull(),
    });
}

/** The article rows. */
const articles = hostTable("attachment_article");
/** The photo rows. */
const photos = hostTable("attachment_photo");
/** The remark rows with their parent's package, type and identifier. */
const remarks = defineTable("attachment_remark", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    parentPackageId: text("parent_package_id").notNull(),
    parentType: text("parent_type").notNull(),
    parentId: text("parent_id").notNull(),
});

/** Map a host type with an owner onto its rows. */
function hostMapping(policy: Policy, table: typeof articles): TableMapping {
    return {
        policy,
        table,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { owner: { column: "owner", scope: "universe" } },
    };
}

/** Where each type's objects live. */
const typeMappings: TableMapping[] = [
    hostMapping(article, articles),
    hostMapping(photo, photos),
    {
        policy: remark,
        table: remarks,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {
            parent: {
                column: "parentId",
                subject: {
                    packageId: "parentPackageId",
                    type: "parentType",
                    scope: "scope",
                },
            },
        },
    },
];

test("allow remarks by parent access", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "attachment",
            tables: [...accessTables, articles, photos, remarks],
        }),
        { environment: environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const authorizer = new Authorizer([article, photo, remark], typeMappings);
    await new TestAccess(database, environment).replicateScope(
        space.reference(Scope.universe.id, "personal"),
        space,
    );

    // give alice an article and a photo, bob an article, and remark on each
    await database.insert(articles).values([
        { id: "a1", scope: "personal", owner: "alice" },
        { id: "a2", scope: "personal", owner: "bob" },
    ]);
    await database.insert(photos).values([{ id: "p1", scope: "personal", owner: "alice" }]);
    const packageId = module1.package.id;
    await database.insert(remarks).values([
        {
            id: "r1",
            scope: "personal",
            parentPackageId: packageId,
            parentType: "article",
            parentId: "a1",
        },
        {
            id: "r2",
            scope: "personal",
            parentPackageId: packageId,
            parentType: "photo",
            parentId: "p1",
        },
        {
            id: "r3",
            scope: "personal",
            parentPackageId: packageId,
            parentType: "article",
            parentId: "a2",
        },
        {
            id: "r4",
            scope: "personal",
            parentPackageId: packageId,
            parentType: "photo",
            parentId: "a1",
        },
    ]);

    // decide each remark in memory and by query
    const alice = AccessContext.of(Caller.of(principal.user.reference("universe", "alice")), 1000);
    const authorization = new Authorization(
        authorizer,
        await Transaction.open(database),
        () => alice,
        environment,
        { within: async () => [] },
    );
    const decided = [];
    for (const id of ["r1", "r2", "r3", "r4"]) {
        const decision = await authorization.check(
            remark.permission("read"),
            remark.reference("personal", id),
        );
        decided.push([id, decision.isAllowed]);
    }
    const queried = (
        await listRows(
            authorization.authorizer,
            database.snapshot(),
            remark.permission("read"),
            await authorization.in("personal"),
            remarks,
        )
    ).map((row) => ({ id: row["id"] }));

    // allow the remarks on her contributing article and her photo, never bob's article or a missing photo
    expect(decided).toEqual([
        ["r1", true],
        ["r2", true],
        ["r3", false],
        ["r4", false],
    ]);
    expect(queried.map((row) => row.id)).toEqual(["r1", "r2"]);
});

/** Albums that their owner manages and their editor reads. */
const album = new Policy(module1.package, {
    name: "album",
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        editor: { subjects: [principal.user], grantedBy: null },
    },
    permissions: { read: union(relation("owner"), relation("editor")), manage: relation("owner") },
    reserved: ["read", "manage"],
    grantedBy: "manage",
});

/** Pictures in an album, read by a guest as well, that grant nothing of their own. */
const picture = new Policy(module1.package, {
    name: "picture",
    relations: {
        parent: { subjects: [album], grantedBy: null },
        guest: { subjects: [principal.user], grantedBy: null },
    },
    permissions: { read: union(through("parent", "read"), relation("guest")) },
    reserved: ["read"],
});

/** The album rows. */
const albums = defineTable("visibility_album", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    owner: text("owner").notNull(),
    editor: text("editor").notNull(),
});
/** The picture rows. */
const pictures = defineTable("visibility_picture", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    parent: text("parent").notNull(),
    guest: text("guest").notNull(),
});

test("show relationships by the grant of what an object is in", async () => {
    // map albums, their pictures, and articles, which are in their scope alone
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "visibility",
            tables: [...accessTables, spaceTable, albums, pictures, articles],
        }),
        { environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const people = { scope: Scope.universe.id };
    const place = { id: "id", scope: "scope", attributes: {} };
    const authorizer = new Authorizer(
        [space, album, picture, article, remark],
        [
            ...mappings.filter((mapping) => mapping.policy === space),
            {
                ...place,
                policy: album,
                table: albums,
                relations: {
                    owner: { column: "owner", ...people },
                    editor: { column: "editor", ...people },
                },
            },
            {
                ...place,
                policy: picture,
                table: pictures,
                relations: { parent: { column: "parent" }, guest: { column: "guest", ...people } },
            },
            hostMapping(article, articles),
        ],
    );

    // give ada an album that eve edits, with a picture that max is a guest of, and max articles
    const access = new TestAccess(database, environment);
    const personal = space.reference(Scope.universe.id, "personal");
    await access.replicateScope(personal, space);
    await access.replicateOwner(personal, userSubject("sam"), 0);
    await database
        .insert(albums)
        .values([{ id: "album", scope: "personal", owner: "ada", editor: "eve" }]);
    await database
        .insert(pictures)
        .values([{ id: "picture", scope: "personal", parent: "album", guest: "max" }]);
    await database.insert(articles).values([
        { id: "max", scope: "personal", owner: "max" },
        { id: "sam", scope: "personal", owner: "sam" },
        { id: "global", scope: Scope.universe.id, owner: "max" },
    ]);

    // ask each person whether they see who the others are
    const snapshot = database.snapshot();
    const ask = async (id: string, target: ObjectReference) => {
        const caller = AccessContext.of(Caller.of(userSubject(id)), 1000);
        const asking = await authorizer.resolve(snapshot, target.scope, caller);
        const { isAllowed, missing } = await authorizer.checkVisibility(snapshot, target, asking);

        return isAllowed ? "shown" : `${missing?.type}.${missing?.name}`;
    };
    const inAlbum = picture.reference("personal", "picture");
    const answers = {
        owner: await ask("ada", inAlbum),
        editor: await ask("eve", inAlbum),
        guest: await ask("max", inAlbum),
        stranger: await ask("bob", inAlbum),
        spaceOwner: await ask("sam", article.reference("personal", "sam")),
        spaceOwnerUnread: await ask("sam", article.reference("personal", "max")),
        reader: await ask("max", article.reference("personal", "max")),
        nowhere: await ask("max", article.reference(Scope.universe.id, "global")),
    };

    // show them to whoever reads the object and may grant what it is in
    expect(answers).toEqual({
        owner: "shown",
        editor: "album.manage",
        guest: "album.manage",
        stranger: "picture.read",
        spaceOwner: "shown",
        spaceOwnerUnread: "article.read",
        reader: "space.manage",
        nowhere: "universe.grant",
    });
});

/** Binders read by their owner. */
const binder = new Policy(module1.package, {
    name: "binder",
    relations: { owner: { subjects: [principal.user], grantedBy: null } },
    permissions: { read: relation("owner") },
    reserved: ["read"],
});

/** Sheets read by their owner and through their binder. */
const sheet = new Policy(module1.package, {
    name: "sheet",
    attributes: { access: "string" },
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        binder: { subjects: ["binder"], grantedBy: null },
    },
    permissions: { read: union(relation("owner"), through("binder", "read")) },
    reserved: ["read"],
    private: { access: "private" },
});

/** The binder rows. */
const binders = hostTable("private_binder");
/** The sheet rows. */
const sheets = defineTable("private_sheet", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    owner: text("owner").notNull(),
    binder: text("binder").notNull(),
    access: text("access").notNull(),
});

test("hide a private object from the readers of what it is in", async () => {
    // store open and private sheets in alice's binder
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({ name: "private", tables: [...accessTables, binders, sheets] }),
        { environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await new TestAccess(database, environment).replicateScope(
        space.reference(Scope.universe.id, "personal"),
        space,
    );
    await database.insert(binders).values([{ id: "f1", scope: "personal", owner: "alice" }]);
    const placed = { scope: "personal", binder: "f1" };
    await database.insert(sheets).values([
        { ...placed, id: "s1", owner: "bob", access: "open" },
        { ...placed, id: "s2", owner: "bob", access: "private" },
        { ...placed, id: "s3", owner: "alice", access: "private" },
    ]);

    // check and list the sheets as both people
    const authorizer = new Authorizer(
        [binder, sheet],
        [
            hostMapping(binder, binders),
            {
                ...hostMapping(sheet, sheets),
                attributes: { access: "access" },
                relations: {
                    owner: { column: "owner", scope: "universe" },
                    binder: { column: "binder" },
                },
            },
        ],
    );
    const reading = sheet.permission("read");
    const read: Record<string, { decided: string[]; listed: unknown[] }> = {};
    for (const person of ["alice", "bob"]) {
        const context = AccessContext.of(Caller.of(user(person)), 1000);
        const authorization = new Authorization(
            authorizer,
            await Transaction.open(database),
            () => context,
            environment,
            { within: async () => [] },
        );
        const decided: string[] = [];
        for (const id of ["s1", "s2", "s3"]) {
            const { isAllowed } = await authorization.check(
                reading,
                sheet.reference("personal", id),
            );
            if (isAllowed) {
                decided.push(id);
            }
        }
        const access = await authorization.in("personal");
        const listed = await listRows(authorizer, database.snapshot(), reading, access, sheets);
        read[person] = { decided, listed: listed.map((row) => row["id"]) };
    }

    // expect the binder to give the open sheet alone
    expect(read).toEqual({
        alice: { decided: ["s1", "s3"], listed: ["s1", "s3"] },
        bob: { decided: ["s1", "s2"], listed: ["s1", "s2"] },
    });
});

test("prefetch parent targets in bulk when filtering remarks", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "attachment-bulk",
            tables: [...accessTables, articles, photos, remarks],
        }),
        { environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const authorizer = new Authorizer([article, photo, remark], typeMappings);
    await new TestAccess(database, environment).replicateScope(
        space.reference(Scope.universe.id, "personal"),
        space,
    );

    // seed twenty remarks across two articles, ten belonging to alice and ten to bob
    await database.insert(articles).values([
        { id: "a1", scope: "personal", owner: "alice" },
        { id: "a2", scope: "personal", owner: "bob" },
    ]);
    const packageId = module1.package.id;
    const seeded = Array.from({ length: 20 }, (_, index) => ({
        id: `r${String(index)}`,
        scope: "personal",
        parentPackageId: packageId,
        parentType: "article",
        parentId: index < 10 ? "a1" : "a2",
    }));
    await database.insert(remarks).values(seeded);

    // filter all twenty remarks and verify parent lookups run in O(1) queries
    const alice = AccessContext.of(Caller.of(principal.user.reference("universe", "alice")), NOW);
    const access = await authorizer.resolve(database.snapshot(), "personal", alice);
    const before = simulation.telemetry.spans.length;
    const allowed = await listRows(
        authorizer,
        database.snapshot(),
        remark.permission("read"),
        access,
        remarks,
    );
    const spans = simulation.telemetry.spans.slice(before).filter((span) => span.name === "SELECT");

    expect(allowed.map((row) => row["id"])).toEqual(
        Array.from({ length: 10 }, (_, index) => `r${String(index)}`),
    );
    expect(spans.length).toBeLessThanOrEqual(5);
});

/** Realms, root scopes with districts, read by the principals inside them. */
const realm = new Policy(module4.package, {
    name: "realm",
    permissions: { reside: contained() },
    scope: true,
});

/** Districts: scopes in a realm, read by principals inside and visited by installations inside. */
const district = new Policy(module4.package, {
    name: "district",
    permissions: { reside: contained(), visit: contained(principal.installation) },
    scope: true,
});

/** Lots, objects living in a district, looked at by whoever visits the district. */
const lot = new Policy(module4.package, {
    name: "lot",
    relations: { district: { subjects: [district], grantedBy: null, isScope: true } },
    permissions: { look: through("district", "visit") },
});

/** Parcels, objects living in a realm, read only by the installations inside the realm. */
const parcel = new Policy(module4.package, {
    name: "parcel",
    permissions: { reside: contained(principal.installation) },
});

/** The homes, global scopes whose rows the universe stores by identifier alone. */
const homeTable = defineTable("example_home", { id: text("id").primaryKey() });

/** Homes living in a realm, keyed in their scope. */
const placeTable = defineTable("example_place", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The realms', districts' and parcels' tables. */
const parcelMappings: TableMapping[] = [
    { policy: realm, table: accountTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    {
        policy: district,
        table: spaceTable,
        id: "id",
        scope: "account",
        attributes: {},
        relations: {},
    },
    { policy: parcel, table: groupTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    { policy: lot, table: teamTable, id: "id", scope: "scope", attributes: {}, relations: {} },
];

test("permit contained principals", async () => {
    // place two districts in one realm and one district in another
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const authorizer = new Authorizer([realm, district, parcel, lot], parcelMappings);
    const scopes = [
        [realm.reference("universe", "near"), realm],
        [realm.reference("universe", "far"), realm],
        [district.reference("near", "inside"), district],
        [district.reference("near", "sibling"), district],
        [district.reference("far", "outside"), district],
    ] as const;
    for (const [scope, policy] of scopes) {
        await new TestAccess(database, environment).replicateScope(scope, policy);
    }
    await database.insert(accountTable).values([
        { id: "near", scope: "universe" },
        { id: "far", scope: "universe" },
    ]);
    await database.insert(spaceTable).values([
        { id: "inside", account: "near" },
        { id: "sibling", account: "near" },
        { id: "outside", account: "far" },
    ]);

    await database.insert(groupTable).values([{ id: "plot", scope: "near" }]);
    await database.insert(teamTable).values([{ id: "yard", scope: "inside", member: "nobody" }]);

    // decide a principal on a row, placed in the scopes its universe vouches, in memory and in SQL
    const snapshot = database.snapshot();
    const permits = async (
        target: ObjectReference,
        scope: string,
        subject = principal.installation.reference(scope, "app"),
        name = "reside",
    ) => {
        const groups = await vouched(snapshot, subject);
        const caller = AccessContext.of({ ...Caller.of(subject), groups }, 1000);
        const isScope = target.type === realm.name || target.type === district.name;
        const holder = isScope ? target.id : target.scope;
        const access = await authorizer.resolve(snapshot, holder, caller);
        const asked = { ...target, name };
        const memory = await authorizer.check(snapshot, asked, target, access);
        const { table } = authorizer.schema.requireMapping(target);
        const isPermitted = await isListed(authorizer, snapshot, asked, access, table, target.id);

        return [scope, memory.isAllowed, isPermitted];
    };

    // permit the district only to its installation
    const inside = district.reference("near", "inside");
    expect(
        await Promise.all(["inside", "sibling", "near"].map((scope) => permits(inside, scope))),
    ).toEqual([
        ["inside", true, true],
        ["sibling", false, false],
        ["near", false, false],
    ]);

    // permit the realm to its installation and those of its districts, refusing another realm's
    const near = realm.reference("universe", "near");
    expect(
        await Promise.all(["inside", "near", "outside"].map((scope) => permits(near, scope))),
    ).toEqual([
        ["inside", true, true],
        ["near", true, true],
        ["outside", false, false],
    ]);

    // permit a parcel to the installations inside its realm, refusing a machine living there and another realm's installation
    const plot = parcel.reference("near", "plot");
    expect([
        await permits(plot, "inside"),
        await permits(plot, "near"),
        await permits(plot, "near", principal.machine.reference("near", "machine-a")),
        await permits(plot, "outside"),
    ]).toEqual([
        ["inside", true, true],
        ["near", true, true],
        ["near", false, false],
        ["outside", false, false],
    ]);

    // permit a lot to the installations inside its district through the district's typed containment, refusing a machine living there and a sibling's installation
    const yard = lot.reference("inside", "yard");
    expect([
        await permits(yard, "inside", undefined, "look"),
        await permits(yard, "inside", principal.machine.reference("inside", "pc"), "look"),
        await permits(yard, "sibling", undefined, "look"),
    ]).toEqual([
        ["inside", true, true],
        ["inside", false, false],
        ["sibling", false, false],
    ]);
});

test("resolve bound credentials", async () => {
    // place a district in each of two realms
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const authorizer = new Authorizer([realm, district, parcel, lot], parcelMappings);
    for (const [scope, policy] of [
        [realm.reference("universe", "near"), realm],
        [realm.reference("universe", "far"), realm],
        [district.reference("near", "inside"), district],
        [district.reference("far", "outside"), district],
    ] as const) {
        await new TestAccess(database, environment).replicateScope(scope, policy);
    }

    // resolve a caller whose credential is bound to the near realm in each scope
    const subject = principal.user.reference("universe", "ada");
    const credential = { ...sessionCredential("1", 1000), scope: "near" };
    const caller = {
        subject: subject,
        groups: [],
        credential: credential,
        now: 1000,
        attributes: {},
        actors: [],
        contacts: [],
        linkSecrets: [],
        grants: [],
        permissions: [],
    };
    const snapshot = database.snapshot();
    const resolved = await Promise.all(
        ["near", "inside", "far", "outside", "universe"].map((scope) =>
            refusal(authorizer.resolve(snapshot, scope, caller)),
        ),
    );

    // resolve the realm, its district and the universe, its ancestor, refusing the other realm and its district
    const refused = [
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: the caller's credential only applies to 'near'",
    ];
    expect(resolved).toEqual(["done", "done", refused, refused, "done"]);
});

test("contain space principals", async () => {
    // store homes, global scopes in a realm whose rows the universe stores, and a person relating to one home
    const home = new Policy(module4.package, {
        name: "home",
        permissions: { reside: contained() },
        scope: true,
        isGlobal: true,
    });
    const person = new Policy(module4.package, {
        name: "person",
        relations: { home: { subjects: [home] } },
        permissions: { contact: through("home", "reside") },
    });
    const authorizer = new Authorizer(
        [realm, home, person],
        [
            {
                policy: realm,
                table: accountTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: {},
            },
            { policy: home, table: homeTable, id: "id", attributes: {}, relations: {} },
            { policy: person, table: groupTable, id: "id", attributes: {}, relations: {} },
        ],
    );
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create([...fixtureDatabase.tables, homeTable], {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const access = new TestAccess(database, environment);
    await access.replicateScope(realm.reference("universe", "near"), realm);
    await access.replicateScope(home.reference("near", "own"), home);
    await access.replicateScope(home.reference("near", "other"), home);
    await database.insert(accountTable).values({ id: "near", scope: "universe" });
    await database.insert(homeTable).values([{ id: "own" }, { id: "other" }]);
    await database.insert(groupTable).values({ id: "alice", scope: "universe" });
    await access.replicateRelationship(
        person.reference("universe", "alice"),
        "home",
        home.reference("universe", "own"),
        0,
    );

    // decide an installation of each home on the person's contact, in memory and in SQL
    const snapshot = database.snapshot();
    const target = person.reference("universe", "alice");
    const permits = async (scope: string) => {
        // place the installation in the scopes its universe vouches
        const installation = principal.installation.reference(scope, "app");
        const groups = await vouched(snapshot, installation);
        const caller = AccessContext.of({ ...Caller.of(installation), groups }, 1000);
        const resolved = await authorizer.resolve(snapshot, "universe", caller);
        const asked = { ...target, name: "contact" };
        const memory = await authorizer.check(snapshot, asked, target, resolved);
        const listed = await authorizer.checkRows(snapshot, asked, resolved, [
            { id: "alice", scope: "universe" },
        ]);

        return [scope, memory.isAllowed, listed.permitted.has(0)];
    };

    // permit the person's home's installation, which the relation has by its global reference, and refuse another home's
    expect([await permits("own"), await permits("other")]).toEqual([
        ["own", true, true],
        ["other", false, false],
    ]);
});

test("contain global scope principals", async () => {
    // store homes in a realm, each a global scope whose principal callers present at the universe
    const home = new Policy(module4.package, {
        name: "home",
        permissions: { reside: contained() },
        scope: true,
        isGlobal: true,
    });
    const authorizer = new Authorizer(
        [realm, home],
        [
            {
                policy: realm,
                table: accountTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: {},
            },
            {
                policy: home,
                table: placeTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: {},
            },
        ],
    );
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create([...fixtureDatabase.tables, placeTable], {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const access = new TestAccess(database, environment);
    await access.replicateScope(realm.reference("universe", "near"), realm);
    await access.replicateScope(home.reference("near", "own"), home);
    await access.replicateScope(home.reference("near", "other"), home);
    await database.insert(placeTable).values([
        { id: "own", scope: "near" },
        { id: "other", scope: "near" },
    ]);

    // decide each home's universe reference on the home object, deciding in the realm
    const snapshot = database.snapshot();
    const target = home.reference("near", "own");
    const permits = async (id: string) => {
        const caller = AccessContext.of(Caller.of(home.reference("universe", id)), 1000);
        const resolved = await authorizer.resolve(snapshot, "near", caller);

        return (await authorizer.check(snapshot, { ...target, name: "reside" }, target, resolved))
            .isAllowed;
    };

    // allow the home itself, and refuse another home
    expect([await permits("own"), await permits("other")]).toEqual([true, false]);

    // list the home itself
    const caller = AccessContext.of(Caller.of(home.reference("universe", "own")), 1000);
    const resolved = await authorizer.resolve(snapshot, "near", caller);
    const reside = home.permission("reside");
    const listed = await listRows(authorizer, snapshot, reside, resolved, placeTable);
    expect(listed.map((row) => row["id"])).toEqual(["own"]);
});

test("belong to a global scope's permission set under its universe reference", async () => {
    // keep homes in a realm, and memos a home's managers read
    const home = new Policy(module4.package, {
        name: "home",
        relations: { keeper: { subjects: [principal.user] } },
        permissions: { manage: relation("keeper") },
        scope: true,
        isGlobal: true,
    });
    const memo = new Policy(module4.package, {
        name: "memo",
        relations: { reviewer: { subjects: [home.members("manage")] } },
        permissions: { read: relation("reviewer") },
        reserved: ["read"],
    });
    const mapping = { id: "id", scope: "scope", attributes: {}, relations: {} };
    const authorizer = new Authorizer(
        [realm, home, memo],
        [
            { ...mapping, policy: realm, table: accountTable },
            { ...mapping, policy: home, table: placeTable },
            { ...mapping, policy: memo, table: groupTable },
        ],
    );
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create([...fixtureDatabase.tables, placeTable], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const access = new TestAccess(database, environment);
    await access.replicateScope(realm.reference("universe", "near"), realm);
    await access.replicateScope(home.reference("near", "own"), home);
    await database.insert(placeTable).values({ id: "own", scope: "near" });
    await database.insert(groupTable).values({ id: "memo", scope: "own" });

    // let alice keep the home, and its managers review the memo by the home's universe reference
    const target = memo.reference("own", "memo");
    const alice = principal.user.reference("universe", "alice");
    await access.replicateRelationship(home.reference("near", "own"), "keeper", alice, 0);
    const managers = { ...home.reference("universe", "own"), relation: "manage" };
    await access.replicateRelationship(target, "reviewer", managers, 0);

    // allow alice as a manager, and refuse bob
    const snapshot = database.snapshot();
    const reads = async (id: string) => {
        const caller = Caller.of(principal.user.reference("universe", id));
        const resolved = await authorizer.resolve(snapshot, "own", AccessContext.of(caller, 1000));
        const asked = { ...target, name: "read" };

        return (await authorizer.check(snapshot, asked, target, resolved)).isAllowed;
    };
    expect([await reads("alice"), await reads("bob")]).toEqual([true, false]);
});

test("own a principal's scope, leaving reserved permissions to the universe", async () => {
    // keep memos in a person's scope, with purge reserved, and pins whose reserved archive is their memo's
    const memo = new Policy(module4.package, {
        name: "memo",
        permissions: { read: none(), purge: none(), archive: none() },
        reserved: ["purge"],
    });
    const pin = new Policy(module4.package, {
        name: "pin",
        relations: { parent: { subjects: [memo] } },
        permissions: { archive: through("parent", "archive") },
        reserved: ["archive"],
    });
    const mapping = { id: "id", scope: "scope", attributes: {}, relations: {} };
    const authorizer = new Authorizer(
        [memo, pin],
        [
            { ...mapping, policy: memo, table: groupTable },
            { ...mapping, policy: pin, table: placeTable },
        ],
    );
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create([...fixtureDatabase.tables, placeTable], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const access = new TestAccess(database, environment);
    const ada = principal.user.reference("universe", "ada");
    const note = memo.reference("ada", "note");
    await access.replicateScope(ada, principal.user);
    await database.insert(groupTable).values({ id: "note", scope: "ada" });
    await database.insert(placeTable).values({ id: "tack", scope: "ada" });
    await access.replicateRelationship(pin.reference("ada", "tack"), "parent", note, 0);

    // decide a caller's permission on a memo or pin, in memory, in SQL and as its owner
    const snapshot = database.snapshot();
    const permits = async (subject: Subject, target: ObjectReference, name: string) => {
        const caller = AccessContext.of(Caller.of(subject), 1000);
        const resolved = await authorizer.resolve(snapshot, "ada", caller);
        const asked = { ...target, name };
        const memory = await authorizer.check(snapshot, asked, target, resolved);
        const { table } = authorizer.schema.requireMapping(target);
        const isPermitted = await isListed(authorizer, snapshot, asked, resolved, table, target.id);
        const isOwner = await authorizer.isOwner(snapshot, target, resolved);

        return [subject.id, target.type, name, memory.isAllowed, isPermitted, isOwner];
    };

    // let the person own their scope with no row, through a pin's parent too, and keep reserved purge to the universe
    const tack = pin.reference("ada", "tack");
    const root = universe.reference("universe", "universe");
    const bob = principal.user.reference("universe", "bob");
    expect([
        await permits(ada, note, "read"),
        await permits(ada, note, "purge"),
        await permits(ada, tack, "archive"),
        await permits(bob, note, "read"),
        await permits(root, note, "purge"),
    ]).toEqual([
        ["ada", "memo", "read", true, true, true],
        ["ada", "memo", "purge", false, false, true],
        ["ada", "pin", "archive", true, true, true],
        ["bob", "memo", "read", false, false, false],
        ["universe", "memo", "purge", true, true, true],
    ]);
});

test("reserve the aliases of a reserved permission", () => {
    // declare a letter whose reading is reserved, listed by readers and sealed by readers or no one
    const letter = new Policy(module4.package, {
        name: "letter",
        permissions: { read: none(), seal: union(permission("read"), none()) },
        reserved: ["read"],
    });
    const mapping = { id: "id", scope: "scope", attributes: {}, relations: {} };
    const authorizer = new Authorizer(
        [letter],
        [{ ...mapping, policy: letter, table: groupTable }],
    );

    // reserve reading and the listing aliasing it, leaving the union's sealing to its owners
    const reserved = ["read", "list", "seal"].map((name) =>
        authorizer.schema.reserved.has(
            PermissionReference.key({ packageId: letter.package.id, type: "letter", name }),
        ),
    );
    expect(reserved).toEqual([true, true, false]);
});

test("admit realm residents", async () => {
    // relate the near realm's contents to the zone, and the zone to a gate in the far realm
    const zone = new Policy(module4.package, {
        name: "zone",
        relations: { resident: { subjects: ["realm#contained"], grantedBy: null } },
        permissions: { reside: relation("resident") },
    });
    const gate = new Policy(module4.package, {
        name: "gate",
        relations: { zone: { subjects: [zone], grantedBy: null } },
        permissions: { pass: through("zone", "reside") },
    });
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const opened = await TestDatabase.create(fixtureDatabase, { environment, isMigrated: true });
    onTestFinished(() => opened.close());
    const { database } = opened;
    const authorizer = new Authorizer(
        [realm, district, zone, gate],
        [
            nth(parcelMappings, 0),
            nth(parcelMappings, 1),
            { policy: zone, table: regionTable, id: "id", attributes: {}, relations: {} },
            {
                policy: gate,
                table: groupTable,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: {},
            },
        ],
    );
    const fixture = new TestAccess(database, environment);
    for (const [scope, policy] of [
        [realm.reference("universe", "near"), realm],
        [realm.reference("universe", "far"), realm],
        [district.reference("near", "inside"), district],
        [district.reference("far", "outside"), district],
    ] as const) {
        await fixture.replicateScope(scope, policy);
    }
    await database.insert(accountTable).values([
        { id: "near", scope: "universe" },
        { id: "far", scope: "universe" },
    ]);
    await database.insert(spaceTable).values([
        { id: "inside", account: "near" },
        { id: "outside", account: "far" },
    ]);
    await database.insert(regionTable).values([{ id: "north" }]);
    await database.insert(groupTable).values([{ id: "door", scope: "outside" }]);
    const north = zone.reference("universe", "north");
    const resident = { ...realm.reference("universe", "near"), relation: CONTAINED };
    await fixture.replicateRelationship(north, "resident", resident, 0);
    await fixture.replicateRelationship(gate.reference("outside", "door"), "zone", north, 0);

    // decide an installation of each district on the gate inside its realm, in memory and in SQL
    const snapshot = database.snapshot();
    const door = gate.reference("outside", "door");
    const permits = async (scope: string, realmId: string) => {
        const caller = {
            subject: principal.installation.reference(scope, "app"),
            groups: [{ ...realm.reference("universe", realmId), relation: CONTAINED }],
            now: 1000,
            attributes: {},
            actors: [],
            contacts: [],
            linkSecrets: [],
            grants: [],
            permissions: [],
        };
        const access = await authorizer.resolve(snapshot, door.scope, caller);
        const asked = { ...door, name: "pass" };
        const memory = await authorizer.check(snapshot, asked, door, access);
        const isPermitted = await isListed(
            authorizer,
            snapshot,
            asked,
            access,
            groupTable,
            door.id,
        );

        return [scope, memory.isAllowed, isPermitted];
    };

    // pass the near realm's installation inside it, and refuse the far realm's living beside the gate
    expect([await permits("inside", "near"), await permits("outside", "far")]).toEqual([
        ["inside", true, true],
        ["outside", false, false],
    ]);
});

/** Profiles living at the universe, which their viewers read. */
const profile = new Policy(module4.package, {
    name: "profile",
    relations: { viewer: { subjects: [principal.user] } },
    permissions: { read: relation("viewer"), manage: none() },
    grantedBy: "manage",
});

/** Cards in a space, read through the global profile they show by a plain or a typed field. */
const card = new Policy(module4.package, {
    name: "card",
    relations: { profile: { subjects: [profile] }, holder: { subjects: [profile] } },
    permissions: {
        read: through("profile", "read"),
        view: through("holder", "read"),
        manage: none(),
    },
    grantedBy: "manage",
});

/** The profiles, keyed alone, as global rows are. */
const profileTable = defineTable("example_profile", { id: text("id").primaryKey() });

/** The cards, with their profile as a plain field and as a typed subject. */
const cardTable = defineTable("example_card", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    profile: text("profile"),
    holderPackage: text("holder_package"),
    holderType: text("holder_type"),
    holderScope: text("holder_scope"),
    holder: text("holder"),
});

/** The mappings of profiles at the universe and of cards in their spaces. */
const profileMappings: TableMapping[] = [
    { policy: profile, table: profileTable, id: "id", attributes: {}, relations: {} },
    {
        policy: card,
        table: cardTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {
            profile: { column: "profile" },
            holder: {
                column: "holder",
                subject: { packageId: "holderPackage", type: "holderType", scope: "holderScope" },
            },
        },
    },
];

test("follow relations to global types", async () => {
    // store a profile carol views, and a card in a space showing it through both fields
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create([...accessTables, profileTable, cardTable], {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const authorizer = new Authorizer([space, profile, card], profileMappings);
    const access = new TestAccess(database, environment);
    await access.replicateScope(space.reference("universe", "personal"), space);
    await database.insert(profileTable).values({ id: "p1" });
    await database.insert(cardTable).values({
        id: "c1",
        scope: "personal",
        profile: "p1",
        holderPackage: module4.package.id,
        holderType: "profile",
        holderScope: "universe",
        holder: "p1",
    });
    await access.replicateRelationship(
        profile.reference("universe", "p1"),
        "viewer",
        principal.user.reference("universe", "carol"),
        0,
    );

    // decide each caller's read through either field, in memory and as SQL
    const snapshot = database.snapshot();
    const target = card.reference("personal", "c1");
    const permits = async (caller: string) => {
        const resolved = await authorizer.resolve(
            snapshot,
            "personal",
            AccessContext.of(Caller.of(principal.user.reference("universe", caller)), 1000),
        );
        const selected = async (name: "read" | "view") =>
            (
                await listRows(
                    authorizer,
                    database.snapshot(),
                    card.permission(name),
                    resolved,
                    cardTable,
                )
            )
                .map((row) => ({ id: row["id"] }))
                .map((row) => row.id);

        return {
            read: (await authorizer.check(snapshot, card.permission("read"), target, resolved))
                .isAllowed,
            view: (await authorizer.check(snapshot, card.permission("view"), target, resolved))
                .isAllowed,
            readable: await selected("read"),
            viewable: await selected("view"),
        };
    };

    // allow the profile's viewer through both fields, and refuse a stranger
    expect({ carol: await permits("carol"), dave: await permits("dave") }).toEqual({
        carol: { read: true, view: true, readable: ["c1"], viewable: ["c1"] },
        dave: { read: false, view: false, readable: [], viewable: [] },
    });
});

/** Organizations, with editors and viewers whose permissions apply everywhere below them. */
const org = new Policy(module1.package, {
    name: "org",
    relations: { editor: { subjects: [principal.user] }, viewer: { subjects: [principal.user] } },
    permissions: {
        read: union(relation("viewer"), relation("editor")),
        write: relation("editor"),
    },
    scope: true,
});

/** Folders in an organization, inheriting its permissions through their enclosing scope. */
const folder = new Policy(module1.package, {
    name: "folder",
    relations: {
        org: { subjects: [org], grantedBy: null, isScope: true },
        editor: { subjects: [principal.user] },
        viewer: { subjects: [principal.user] },
    },
    permissions: {
        read: union(relation("viewer"), relation("editor"), through("org", "read")),
        write: union(relation("editor"), through("org", "write")),
    },
    scope: true,
});

/** Documents in a folder, with an owner field and the folder's permissions. */
const document = new Policy(module1.package, {
    name: "doc",
    relations: {
        owner: { subjects: [principal.user], grantedBy: null },
        folder: { subjects: [folder], grantedBy: null, isScope: true },
    },
    permissions: {
        read: union(relation("owner"), through("folder", "read")),
        write: union(relation("owner"), through("folder", "write")),
    },
});

/** The documents, stored in the fixture's item table. */
const documentMapping: TableMapping = {
    policy: document,
    table: item,
    id: "id",
    scope: "scope",
    attributes: {},
    relations: { owner: { column: "owner", scope: "universe" } },
};

/** The people of the scenario. */
const people = {
    carol: principal.user.reference("universe", "carol"),
    dave: principal.user.reference("universe", "dave"),
    erin: principal.user.reference("universe", "erin"),
};

/** The relationships written so far, numbering their identifiers. */
let written = 0;

/** Relate a subject to an object, as declarations and replication do. */
async function relate(
    database: DatabaseConnection,
    object: ObjectReference,
    relationName: string,
    subject: Subject,
): Promise<void> {
    written += 1;
    const id = `relationship-01996ab0-0000-7000-8000-${String(written).padStart(12, "0")}`;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id,
                            object,
                            relation: relationName,
                            subject,
                            createdAt: 1,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );
}

/** Write a document of frank's in the plans folder as its row. */
function documentRow(id: string) {
    return {
        id,
        scope: "plans",
        owner: "frank",
        parent: null,
        row: 0,
        column: 0,
        locked: 0,
        team: 0,
        protected: 0,
    };
}

test("inherit scope relations", async () => {
    // store a folder in an organization, and three documents of someone else in it
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const example = org.reference("universe", "example");
    const plans = folder.reference("example", "plans");
    const replicas = new TestAccess(database, environment);
    await replicas.replicateScope(example, org);
    await replicas.replicateScope(plans, folder);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(item).values(["a", "b", "c"].map((id) => documentRow(id))),
    );

    // make carol an editor of the organization, dave a viewer of the folder, and erin nothing
    await relate(database, example, "editor", people.carol);
    await relate(database, plans, "viewer", people.dave);
    const authorizer = new Authorizer([org, folder, document], [documentMapping]);

    // list the documents each reads and edits, in SQL and in memory alike
    const allowed = async (person: keyof typeof people, name: "read" | "write") => {
        const context = AccessContext.of(Caller.of(people[person]), 1000);
        const access = await authorizer.resolve(database.snapshot(), "plans", context);
        const listed = (
            await listRows(authorizer, database.snapshot(), document.permission(name), access, item)
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
        const checked = (
            await authorizer.check(
                database.snapshot(),
                document.permission(name),
                document.reference("plans", "a"),
                access,
            )
        ).isAllowed;

        return [listed, checked];
    };
    expect([
        await allowed("carol", "read"),
        await allowed("carol", "write"),
        await allowed("dave", "read"),
        await allowed("dave", "write"),
        await allowed("erin", "read"),
    ]).toEqual([
        [["a", "b", "c"], true],
        [["a", "b", "c"], true],
        [["a", "b", "c"], true],
        [[], false],
        [[], false],
    ]);
});

test("refuse undecidable inherited permissions", () => {
    // read a folder permission of viewers who are also editors, beyond a union of relationships
    const narrowed = new Policy(module1.package, {
        name: "folder",
        relations: {
            org: { subjects: [org], grantedBy: null, isScope: true },
            editor: { subjects: [principal.user] },
            viewer: { subjects: [principal.user] },
        },
        permissions: {
            read: intersection(relation("viewer"), relation("editor")),
            write: relation("editor"),
        },
        scope: true,
    });
    const inside = new Policy(module1.package, {
        name: "doc",
        relations: { folder: { subjects: [narrowed], grantedBy: null, isScope: true } },
        permissions: { read: through("folder", "read") },
    });
    expect(
        () => new Authorizer([org, narrowed, inside], [{ ...documentMapping, policy: inside }]),
    ).toThrow("'folder.read' is a chain permission: it can use relations only");
});

test("inherit an enclosing permission of a field relation", () => {
    // let people act through their own row, and share documents with shelf readers
    const person = new Policy(module1.package, {
        name: "person",
        relations: { self: { subjects: [principal.user] } },
        permissions: { act: relation("self") },
        reserved: ["act"],
        scope: true,
    });
    const shelf = new Policy(module1.package, {
        name: "shelf",
        relations: { person: { subjects: [person], grantedBy: null, isScope: true } },
        permissions: { read: through("person", "act") },
        scope: true,
    });
    const inside = new Policy(module1.package, {
        name: "doc",
        relations: {
            shelf: { subjects: [shelf], grantedBy: null, isScope: true },
            reader: { subjects: [shelf.members("read")] },
        },
        permissions: { read: union(relation("reader"), through("shelf", "read")) },
    });
    const persons = defineTable("example_person", { id: text("id").primaryKey() });
    const authorizer = new Authorizer(
        [person, shelf, inside],
        [
            {
                policy: person,
                table: persons,
                id: "id",
                attributes: {},
                relations: { self: { column: "id", scope: "universe" } },
            },
            { ...documentMapping, policy: inside, relations: {} },
        ],
    );

    // expect the chain to reach the person's field relation
    expect(
        authorizer.schema.memberships.filter((membership) => membership.type === "person"),
    ).toEqual([{ packageId: module1.package.id, type: "person", relation: "self" }]);
});

test("share by another object's permission", async () => {
    // store a team with its viewers and editors as readers, and a note shared with its readers
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const team = new Policy(module1.package, {
        name: "crew",
        relations: {
            editor: { subjects: [principal.user] },
            viewer: { subjects: [principal.user] },
        },
        permissions: { read: union(relation("viewer"), relation("editor")) },
    });
    const note = new Policy(module1.package, {
        name: "memo",
        relations: { reader: { subjects: [team.members("read")] } },
        permissions: { read: relation("reader") },
    });
    const authorizer = new Authorizer(
        [team, note],
        [{ ...documentMapping, policy: note, relations: {} }],
    );
    await new TestAccess(database, environment).replicateScope(
        org.reference("universe", "plans"),
        org,
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(item).values({
                id: "a",
                scope: "plans",
                owner: "frank",
                parent: null,
                row: 0,
                column: 0,
                locked: 0,
                team: 0,
                protected: 0,
            }),
    );
    const crew = team.reference("plans", "core");
    await relate(database, crew, "editor", people.carol);
    await relate(database, crew, "viewer", people.dave);
    await relate(database, note.reference("plans", "a"), "reader", {
        ...crew,
        relation: "read",
    });

    // let the team's editor and viewer read the note, and nobody else, in SQL and in memory alike
    const reads = async (person: keyof typeof people) => {
        const context = AccessContext.of(Caller.of(people[person]), 1000);
        const access = await authorizer.resolve(database.snapshot(), "plans", context);
        const listed = (
            await listRows(authorizer, database.snapshot(), note.permission("read"), access, item)
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
        const checked = (
            await authorizer.check(
                database.snapshot(),
                note.permission("read"),
                note.reference("plans", "a"),
                access,
            )
        ).isAllowed;

        return [listed, checked];
    };
    expect([await reads("carol"), await reads("dave"), await reads("erin")]).toEqual([
        [["a"], true],
        [["a"], true],
        [[], false],
    ]);
});

test("share with enclosing readers", async () => {
    // store a document in a folder of an organization, shared with the folder's readers
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const shared = new Policy(module1.package, {
        name: "memo",
        relations: { reader: { subjects: [folder.members("read")] } },
        permissions: { read: relation("reader") },
    });
    const authorizer = new Authorizer(
        [org, folder, shared],
        [{ ...documentMapping, policy: shared, relations: {} }],
    );
    const example = org.reference("universe", "example");
    const plans = folder.reference("example", "plans");
    const replicas = new TestAccess(database, environment);
    await replicas.replicateScope(example, org);
    await replicas.replicateScope(plans, folder);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(item).values({
                id: "a",
                scope: "plans",
                owner: "frank",
                parent: null,
                row: 0,
                column: 0,
                locked: 0,
                team: 0,
                protected: 0,
            }),
    );
    await relate(database, example, "editor", people.carol);
    await relate(database, plans, "viewer", people.dave);
    await relate(database, shared.reference("plans", "a"), "reader", {
        ...plans,
        relation: "read",
    });

    // let the organization's editor and the folder's viewer read the document, and nobody else, in SQL and in memory alike
    const reads = async (person: keyof typeof people) => {
        const context = AccessContext.of(Caller.of(people[person]), 1000);
        const access = await authorizer.resolve(database.snapshot(), "plans", context);
        const listed = (
            await listRows(authorizer, database.snapshot(), shared.permission("read"), access, item)
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
        const checked = (
            await authorizer.check(
                database.snapshot(),
                shared.permission("read"),
                shared.reference("plans", "a"),
                access,
            )
        ).isAllowed;

        // decide the same row from the organization, descending into the folder
        const above = await authorizer.resolve(database.snapshot(), "example", context);
        const below = await above.descend(database.snapshot(), ["plans"]);
        const descended = await authorizer.checkRows(
            database.snapshot(),
            shared.permission("read"),
            above,
            [{ id: "a", scope: "plans" }],
            below,
        );

        return [listed, checked, descended.permitted.has(0)];
    };
    expect([await reads("carol"), await reads("dave"), await reads("erin")]).toEqual([
        [["a"], true, true],
        [["a"], true, true],
        [[], false, false],
    ]);
});

test("read permissions through scopes", async () => {
    // store notes in a shop serving its workers and in a club declaring no serving
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const shop = new Policy(module1.package, {
        name: "shop",
        relations: { worker: { subjects: [principal.user] } },
        permissions: { serve: relation("worker") },
        scope: true,
    });
    const clubScope = new Policy(module1.package, {
        name: "club",
        relations: { worker: { subjects: [principal.user] } },
        permissions: { read: relation("worker") },
        scope: true,
    });
    const note = new Policy(module1.package, {
        name: "note",
        relations: {
            owner: { subjects: [principal.user], grantedBy: null },
            scope: { subjects: [], isScope: true },
        },
        permissions: { read: union(relation("owner"), through("scope", "serve")) },
    });
    const corner = shop.reference("universe", "corner");
    const chessScope = clubScope.reference("universe", "chess");
    const replicas = new TestAccess(database, environment);
    await replicas.replicateScope(corner, shop);
    await replicas.replicateScope(chessScope, clubScope);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(item).values([
                { ...documentRow("a"), scope: "corner" },
                { ...documentRow("b"), scope: "chess" },
            ]),
    );

    // make dave a worker of both
    await relate(database, corner, "worker", people.dave);
    await relate(database, chessScope, "worker", people.dave);
    const authorizer = new Authorizer(
        [shop, clubScope, note],
        [{ ...documentMapping, policy: note }],
    );

    // list and check the notes dave reads in each scope, in SQL and in memory alike
    const reads = async (scope: string, id: string) => {
        const context = AccessContext.of(Caller.of(people.dave), 1000);
        const access = await authorizer.resolve(database.snapshot(), scope, context);
        const listed = (
            await listRows(authorizer, database.snapshot(), note.permission("read"), access, item)
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
        const checked = (
            await authorizer.check(
                database.snapshot(),
                note.permission("read"),
                note.reference(scope, id),
                access,
            )
        ).isAllowed;

        return [listed, checked];
    };
    expect([await reads("corner", "a"), await reads("chess", "b")]).toEqual([
        [["a"], true],
        [[], false],
    ]);
});

/** Realms, the scopes the vaults and seals live in. */
const sealRealm = new Policy(module4.package, {
    name: "realm",
    relations: {},
    permissions: { reside: contained() },
    scope: true,
});

/** Vaults, opened by their keeper, and named by their code. */
const vault = new Policy(module4.package, {
    name: "vault",
    relations: { keeper: { subjects: [principal.user], grantedBy: null } },
    permissions: { open: relation("keeper") },
    reserved: ["open"],
});

/** Seals on a vault, which name it by its code, broken by whoever opens the vault. */
const seal = new Policy(module4.package, {
    name: "seal",
    relations: { vault: { subjects: [vault], grantedBy: null } },
    permissions: { break: through("vault", "open") },
    reserved: ["break"],
});

/** The realms. */
const realmTable = defineTable("example_key_realm", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The vaults, each with its keeper and its unique code. */
const vaultTable = defineTable("example_key_vault", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    code: text("code").notNull().unique(),
    keeper: text("keeper").notNull(),
});

/** The seals, each naming its vault by code. */
const sealTable = defineTable("example_key_seal", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    vault: text("vault").notNull(),
});

/** The mappings of the types to their tables, a seal's vault matched on its code. */
const sealMappings: TableMapping[] = [
    {
        policy: sealRealm,
        table: realmTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
    },
    {
        policy: vault,
        table: vaultTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { keeper: { column: "keeper", scope: "universe" } },
    },
    {
        policy: seal,
        table: sealTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { vault: { column: "vault", key: "code" } },
    },
];

test("decide keyed relations", async () => {
    // keep a vault coded royal in a realm, a seal naming it by its code, and one naming a code no vault has
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        [...accessTables, realmTable, vaultTable, sealTable],
        {
            environment,
            isMigrated: true,
        },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const crown = sealRealm.reference("universe", "crown");
    await new TestAccess(database, environment).replicateScope(crown, sealRealm);
    await database.transaction(async (transaction) => {
        await transaction.insert(realmTable).values({ id: "crown", scope: "universe" });
        await transaction
            .insert(vaultTable)
            .values({ id: "vault-1", scope: "crown", code: "royal", keeper: "keeper" });
        await transaction.insert(sealTable).values([
            { id: "kept", scope: "crown", vault: "royal" },
            { id: "stray", scope: "crown", vault: "missing" },
        ]);
    });

    // grant the keeper's client opening the royal vault alone
    const keeper = principal.user.reference("universe", "keeper");
    const client = principal.client.reference(Scope.universe.id, "client");
    const gives = [{ permission: vault.permission("open"), scope: "crown", objectId: "vault-1" }];
    const granted = await new TestAccess(database, environment).replicateGrant(
        keeper,
        client,
        gives,
    );
    const credential: AccessContext = {
        ...AccessContext.of(Caller.of(keeper), simulation.clock.now()),
        actors: [client],
        grants: [granted.id],
        permissions: granted.permissions,
    };

    // decide breaking a seal in memory and in SQL, reporting a disagreement between the two
    const authorizer = new Authorizer([sealRealm, vault, seal], sealMappings);
    const snapshot = database.snapshot();
    const person = (id: string) =>
        AccessContext.of(
            Caller.of(principal.user.reference("universe", id)),
            simulation.clock.now(),
        );
    const decideKey = async (target: ObjectReference, context: AccessContext) => {
        const asked = { ...target, name: "break" };
        const access = await authorizer.resolve(snapshot, target.scope, context);
        const memory = await authorizer.check(snapshot, asked, target, access);
        const isPermitted = await isListed(
            authorizer,
            snapshot,
            asked,
            access,
            sealTable,
            target.id,
        );

        return memory.isAllowed === isPermitted ? isPermitted : "disagree";
    };

    // let the keeper and their client break the seal naming the vault's code, and nobody one naming a missing code
    const kept = seal.reference("crown", "kept");
    const stray = seal.reference("crown", "stray");
    expect({
        keeper: await decideKey(kept, person("keeper")),
        stranger: await decideKey(kept, person("stranger")),
        stray: await decideKey(stray, person("keeper")),
        client: await decideKey(kept, credential),
        clientStray: await decideKey(stray, credential),
    }).toEqual({ keeper: true, stranger: false, stray: false, client: true, clientStray: false });
});

/** Assets in one scope, each belonging to the space in its holder column. */
const assetTable = defineTable("example_asset", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    holder: text("holder").notNull(),
});

/** Assets belonging to a space in another account's chain, read by the space's readers. */
const asset = new Policy(module4.package, {
    name: "asset",
    relations: { holder: { subjects: [space], grantedBy: null } },
    permissions: { read: through("holder", "read") },
});

/** The assets' mapping, with their holder as owner wherever the holder lives. */
const assetMapping: TableMapping = {
    policy: asset,
    table: assetTable,
    id: "id",
    scope: "scope",
    attributes: {},
    relations: { holder: { column: "holder", scope: "*" } },
    owner: "holder",
};

/** The holder's account, enclosing the holder. */
const holding = account.reference(Scope.universe.id, "account-1");

/** The holder space, inside its account. */
const holder = space.reference("account-1", "personal");

/** An account unrelated to the holder. */
const unrelated = account.reference(Scope.universe.id, "account-2");

/** The scope storing the assets, inside a third account. */
const homeOwner = space.reference("account-3", "home");

/** Open a database storing assets of a space in another account's home, scopes replicated. */
async function openWithOwner(stored: readonly TableMapping[] = [...homeMappings, assetMapping]) {
    // migrate the access tables beside the scopes and the assets
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(
        defineDatabase({ name: "main", tables: [...fixtureTables, assetTable] }),
        { environment: environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;

    // replicate the accounts, the holder and the home, and store the holder and an asset of it
    const replicas = new TestAccess(database, environment);
    for (const scope of [holding, unrelated, account.reference(Scope.universe.id, "account-3")]) {
        await replicas.replicateScope(scope, account);
    }
    await replicas.replicateScope(holder, space);
    await replicas.replicateScope(homeOwner, space);
    await database.insert(spaceTable).values({ id: holder.id, account: holder.scope });
    await database
        .insert(assetTable)
        .values({ id: "asset-1", scope: homeOwner.id, holder: holder.id });

    // read the assets carol may read, by SQL and by grant trees
    const authorizer = new Authorizer([...policies, asset], stored);
    const readable = async () => {
        const snapshot = database.snapshot();
        const context = AccessContext.of(Caller.of(carol), TEST_START);
        const access = await authorizer.resolve(snapshot, homeOwner.id, context);
        const selected = (
            await listRows(
                authorizer,
                database.snapshot(),
                asset.permission("read"),
                access,
                assetTable,
            )
        ).map((row) => ({ id: row["id"] }));
        const assets = await database.select().from(assetTable).orderBy(asc(assetTable.id));
        const checked = await authorizer.checkRows(
            snapshot,
            asset.permission("read"),
            access,
            assets,
        );

        return {
            selected: selected.map((row) => row.id),
            checked: assets.flatMap((row, position) =>
                checked.permitted.has(position) ? [row.id] : [],
            ),
        };
    };

    // define a role reading assets in a scope, bound there to carol
    const reader = (scope: ObjectReference) =>
        replicas.replicateRole(
            scope,
            {
                name: "asset-reader",
                description: "Reads assets",
                permissions: [asset.permission("read")],
            },
            carol,
        );

    // bind a role to carol on another object
    const bind = async (object: ObjectReference, role: string, subject: Subject = carol) => {
        await database.transaction(
            async (transaction) =>
                await transaction.insert(accessRelationship).values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(
                            accessRelationship,
                            Relationship.encode({
                                id: Identifier.create("relationship", environment),
                                object,
                                role,
                                subject,
                                createdAt: 0,
                                expiresAt: null,
                            }),
                        ),
                    ),
                ),
        );
    };

    return { readable, reader, bind, replicas };
}

test("cover rows by owner roles", async () => {
    const { readable, reader } = await openWithOwner();
    const empty = { selected: [], checked: [] };
    const covered = { selected: ["asset-1"], checked: ["asset-1"] };

    // read nothing without a role, and nothing through a role on an unrelated account
    const before = await readable();
    await reader(unrelated);
    const unrelatedRole = await readable();

    // read the asset through a role on its holder, and through one on the holder's account
    await reader(holder);
    const byOwner = await readable();

    expect({ before, unrelatedRole, byOwner }).toEqual({
        before: empty,
        unrelatedRole: empty,
        byOwner: covered,
    });
});

test("cover via the scope chain", async () => {
    // read the assets with every type declared but no space table, the holder's type
    const stored = [...homeMappings, assetMapping].filter((mapping) => mapping.policy !== space);
    const { readable, reader } = await openWithOwner(stored);

    // read the asset through a role on its holder, which the scope chain reaches
    await reader(holder);
    expect(await readable()).toEqual({ selected: ["asset-1"], checked: ["asset-1"] });
});

test("cover by account roles", async () => {
    const { readable, reader } = await openWithOwner();

    // read the asset through a role defined and bound on the holder's account
    await reader(holding);
    expect(await readable()).toEqual({ selected: ["asset-1"], checked: ["asset-1"] });
});

test("ignore outside owner roles", async () => {
    const { readable, reader, bind, replicas } = await openWithOwner();

    // define a reader in an unrelated account, then bind it on the holder
    await replicas.replicateScope(space.reference("account-2", "elsewhere"), space);
    const foreign = await reader(space.reference("account-2", "elsewhere"));
    await bind(holder, foreign);

    // hide the asset, since the role binds only within its scope's chain
    expect(await readable()).toEqual({ selected: [], checked: [] });
});

/** Spaces anyone may read once shared publicly, as a public home space is. */
const publicSpace = new Policy(module4.package, {
    name: "space",
    relations: { public: { subjects: [anyone.all()] } },
    permissions: { read: relation("public"), write: none(), delete: none(), manage: none() },
    grantedBy: "manage",
    scope: true,
    partition: true,
});

test("allow reads of public spaces", async () => {
    // store an account and its public space, the space's row and its scope row, in the space's home
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, environment } = fixture;
    const publicMappings: TableMapping[] = homeMappings.map((mapping) =>
        mapping.policy === space ? { ...mapping, policy: publicSpace } : mapping,
    );
    const authorizer = new Authorizer(
        policies.map((policy) => (policy === space ? publicSpace : policy)),
        publicMappings,
    );
    const home = publicSpace.reference("account-1", "personal");
    await database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    await database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    const access = new TestAccess(database, environment);
    await access.replicateScope(account.reference("universe", "account-1"), account);
    await access.replicateScope(home, publicSpace);

    // show the space to anyone from the start
    await access.replicateRelationship(home, "public", anyone.reference("*", "*"), 0);

    // let a stranger who signed in read it in their scope
    const snapshot = database.snapshot();
    const stranger = await authorizer.resolve(snapshot, "personal", {
        grants: [],
        permissions: [],
        subject: principal.user.reference("universe", "erin"),
        actors: [],
        groups: [],
        contacts: [],
        linkSecrets: [],
        credential: sessionCredential("erin", 1000),
        now: 1000,
        attributes: {},
    });
    expect(
        await authorizer.check(snapshot, publicSpace.permission("read"), home, stranger),
    ).toEqual({ isAllowed: true });
});

test("refuse suspended readers", async () => {
    // let bob read the nodes of a space and own one there, then suspend it
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer, alice, bob, environment } = fixture;
    const access = new TestAccess(database, environment);
    await access.replicateScope(account.reference("universe", "near"), account);
    const suspended = space.reference("near", "suspended");
    await new TestAccess(database, environment).replicateScope(suspended, space);
    const reader = { name: "reader", description: "", permissions: [node.permission("read")] };
    await access.replicateRole(suspended, reader, userSubject("bob"), 1);
    await access.suspendReplica("suspended", 1);
    const stored = {
        ...nth(rows, 0),
        id: "in-suspended",
        scope: "suspended",
        parent: null,
        owner: "bob",
    };
    await database.transaction(
        async (transaction) => await transaction.insert(item).values([stored]),
    );

    // refuse each caller for the gate that stops them, none stopping the stranger
    const snapshot = database.snapshot();
    const read = node.permission("read");
    const refuse = async (caller: typeof bob) => {
        const resolved = await authorizer.resolve(snapshot, "suspended", caller);
        const target = node.reference("suspended", stored.id);
        const refused = await authorizer.refusal(snapshot, read, target, resolved, async (each) =>
            (await authorizer.checkRows(snapshot, read, each, [stored])).permitted.has(0),
        );

        return refused?.message;
    };
    expect([await refuse(bob), await refuse(alice)]).toEqual([
        "scope 'suspended' is forbidden: suspended",
        undefined,
    ]);
});

/** The time every caller acts at. */
const NOW = 1000;

/** Reference a user in the universe. */
function user(id: string): Subject {
    return principal.user.reference("universe", id);
}

test("relate callers to scopes", async () => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer, environment } = fixture;
    const snapshot = database.snapshot();
    const note = node.reference("personal", "a");

    // store the personal space below its account, as every scope has its row
    const replicas = new TestAccess(database, environment);
    const personal = space.reference("account-1", "personal");
    await replicas.replicateScope(account.reference("universe", "account-1"), account);
    await replicas.replicateScope(personal, space);

    // define a role in the personal space to bind on the space itself
    const roleId = schema.identifier("role").parse("role-01996ab0-0000-7000-8000-000000000301");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRole).values({
                id: roleId,
                createdAt: 1,
                updatedAt: 1,
                scope: "personal",
                name: "editor",
                description: "Edits the space",
            }),
    );

    // share a note of the personal space, or bind the role on the space, deciding the caller's relation after each
    const relatedAfter = async (
        subject: Subject,
        caller: string,
        expiresAt: number | null = null,
        isBinding = false,
    ) => {
        // share the note with the subject, or bind the role on the space to it
        const row = Relationship.encode(
            isBinding
                ? {
                      id: Identifier.create("relationship", environment),
                      object: personal,
                      role: roleId,
                      subject,
                      createdAt: 1,
                      expiresAt,
                  }
                : {
                      id: Identifier.create("relationship", environment),
                      object: note,
                      relation: "viewer",
                      subject,
                      createdAt: 1,
                      expiresAt,
                  },
        );
        await database.transaction(
            async (transaction) =>
                await transaction
                    .insert(accessRelationship)
                    .values(
                        Table.completeRow(
                            accessRelationship,
                            Table.values(accessRelationship, row),
                        ),
                    ),
        );

        // decide the caller's relation, then take the share back
        const access = await authorizer.resolve(
            snapshot,
            "personal",
            AccessContext.of(Caller.of(user(caller)), NOW),
        );
        const isRelated = await authorizer.isRelatedIn(snapshot, "personal", access);
        await database.transaction(
            async (transaction) => await transaction.remove(accessRelationship, [row]),
        );

        return isRelated;
    };

    // let carol be a member of a group in the universe, outside the personal scope
    const team = group.reference("universe", "team");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: Identifier.create("relationship", environment),
                            object: team,
                            relation: "member",
                            subject: user("carol"),
                            createdAt: 1,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );

    // relate through each share, and through none for an expired share or a stranger
    expect({
        direct: await relatedAfter(user("carol"), "carol"),
        wildcard: await relatedAfter(principal.user.reference("universe", "*"), "dave"),
        set: await relatedAfter({ ...team, relation: "member" }, "carol"),
        role: await relatedAfter({ ...team, relation: "member" }, "carol", null, true),
        expired: await relatedAfter(user("carol"), "carol", 500),
        stranger: await relatedAfter(user("carol"), "erin"),
    }).toEqual({
        direct: true,
        wildcard: true,
        set: true,
        role: true,
        expired: false,
        stranger: false,
    });
});

/** The package whose installations notes take pins from. */
const PINNING = "package-019f5530-8000-7000-8000-0000000000a1";

/** Packages as the sets of their installations in a scope. */
const installed = new Policy(module1.package, {
    name: "package",
    relations: { installation: { subjects: [principal.installation] } },
    permissions: {},
});

/** Notes their owner reads, which readers and the pinning package's installations pin. */
const pinnedNote = new Policy(module1.package, {
    name: "note",
    relations: { owner: { subjects: [principal.user] } },
    permissions: {
        read: relation("owner"),
        pin: union(permission("read"), subjectSet(installed, PINNING, "installation", "row")),
    },
    reserved: ["read"],
});

/** Installations, each of one package in one scope. */
const installationTable = defineTable("example_installation", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    packageId: text("package_id").notNull(),
});

/** Notes. */
const noteTable = defineTable("example_note", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    owner: text("owner").notNull(),
});

/** Map packages onto their installations by package, and notes onto their table. */
const installationMappings: TableMapping[] = [
    {
        policy: installed,
        table: installationTable,
        id: "packageId",
        scope: "scope",
        attributes: {},
        relations: { installation: { column: "id" } },
    },
    {
        policy: pinnedNote,
        table: noteTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { owner: { column: "owner", scope: Scope.universe.id } },
    },
];

/** Call as a principal running its own code. */
function codeCaller(subject: Subject): AccessContext {
    return {
        subject,
        groups: [],
        actors: [],
        attributes: {},
        now: 1000,
        grants: [],
        permissions: [],
        contacts: [],
        linkSecrets: [],
    };
}

test("permit installations as set members", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const tables = [installationTable, noteTable, ...accessTables];
    const storage = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const authorizer = new Authorizer([installed, pinnedNote, space], installationMappings);
    for (const id of ["space-1", "space-2"]) {
        await new TestAccess(database, environment).replicateScope(
            space.reference(Scope.universe.id, id),
            space,
        );
    }

    // install the pinning package in two spaces and another package in the first
    await database.insert(installationTable).values([
        { id: "installation-pinning", scope: "space-1", packageId: PINNING },
        { id: "installation-other", scope: "space-1", packageId: module1.package.id },
        { id: "installation-elsewhere", scope: "space-2", packageId: PINNING },
    ]);
    await database.insert(noteTable).values({ id: "note-1", scope: "space-1", owner: "alice" });

    // decide pinning the note as its owner and as each installation
    const snapshot = database.snapshot();
    const target = pinnedNote.reference("space-1", "note-1");
    const pin = pinnedNote.permission("pin");
    const subjects = [
        principal.user.reference(Scope.universe.id, "alice"),
        principal.installation.reference("space-1", "installation-pinning"),
        principal.installation.reference("space-1", "installation-other"),
        principal.installation.reference("space-2", "installation-elsewhere"),
    ];
    const decided = await Promise.all(
        subjects.map(async (subject) => {
            const access = await authorizer.resolve(snapshot, "space-1", codeCaller(subject));
            const checked = await authorizer.check(snapshot, pin, target, access);
            const listed = (
                await listRows(authorizer, database.snapshot(), pin, access, noteTable)
            ).map((row) => ({ id: row["id"] }));

            return [checked.isAllowed, listed.map((row) => row.id)];
        }),
    );

    // permit the owner and the pinning package's installation in the note's space alone
    expect(decided).toEqual([
        [true, ["note-1"]],
        [true, ["note-1"]],
        [false, []],
        [false, []],
    ]);
});

test("decide stated relations", async () => {
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const tables = [installationTable, noteTable, ...accessTables];
    const storage = await TestDatabase.create(tables, { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const authorizer = new Authorizer([installed, pinnedNote], installationMappings);
    await new TestAccess(storage.database, environment).replicateScope(
        space.reference(Scope.universe.id, "space-1"),
        space,
    );

    // state the note's owner set for one caller, the note's row stored nowhere here
    const snapshot = storage.database.snapshot();
    const target = pinnedNote.reference("space-1", "note-absent");
    const read = pinnedNote.permission("read");
    const stating = {
        ...codeCaller(principal.space.reference(Scope.universe.id, "space-home")),
        groups: [{ ...target, relation: "owner" }],
    };
    const plain = codeCaller(principal.space.reference(Scope.universe.id, "space-other"));

    // decide reading the note for each caller, by check and by require
    const decided = await Promise.all(
        [stating, plain].map(async (context) => {
            const access = await authorizer.resolve(snapshot, "space-1", context);
            const checked = await authorizer.check(snapshot, read, target, access);
            const required = await authorizer.require(snapshot, [read], target, access).then(
                () => "allowed",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );

            return [checked.isAllowed, required];
        }),
    );

    // allow the caller stating the owner set, refuse the other on the missing row
    expect(decided).toEqual([
        [true, "allowed"],
        [
            false,
            "permission 'note.read' is forbidden: space 'universe/space-other' cannot read note 'space-1/note-absent'",
        ],
    ]);
});

/** Realms, root scopes guarded by their wardens. */
const wardedRealm = new Policy(module4.package, {
    name: "realm",
    relations: { warden: { subjects: [principal.user] } },
    permissions: { reside: contained(), guard: relation("warden") },
    scope: true,
});

/** Districts in a realm, guarded by their wardens and the realm's, ruled only from their home. */
const wardedDistrict = new Policy(module4.package, {
    name: "district",
    relations: {
        realm: { subjects: [wardedRealm], grantedBy: null, isScope: true },
        home: { subjects: [wardedRealm], grantedBy: null },
        warden: { subjects: [principal.user] },
    },
    permissions: {
        reside: contained(),
        guard: union(relation("warden"), through("realm", "guard")),
        rule: through("home", "guard"),
    },
    reserved: ["rule"],
    scope: true,
});

/** Vaults in a realm or a district, opened by their keeper or whoever guards their scope. */
const wardedVault = new Policy(module4.package, {
    name: "vault",
    relations: {
        keeper: { subjects: [principal.user], grantedBy: null },
        scope: { subjects: [wardedRealm, wardedDistrict], grantedBy: null, isScope: true },
    },
    permissions: { open: union(relation("keeper"), through("scope", "guard")) },
});

/** Tickets in a district, used by whoever may open the vault they relate to, and no role. */
const ticket = new Policy(module4.package, {
    name: "ticket",
    relations: { vault: { subjects: [wardedVault], grantedBy: null } },
    permissions: { use: through("vault", "open") },
    reserved: ["use"],
});

/** Zones, scopes nested in a realm or in each other, guarded by their wardens alone. */
const zone = new Policy(module4.package, {
    name: "zone",
    relations: { warden: { subjects: [principal.user] } },
    permissions: { reside: contained(), guard: relation("warden") },
    scope: true,
});

/** Crates in any scope, opened by whoever guards it and peeked into by whoever lives in it. */
const crate = new Policy(module4.package, {
    name: "crate",
    relations: { scope: { subjects: [], grantedBy: null, isScope: true } },
    permissions: { open: through("scope", "guard"), peek: through("scope", "reside") },
});

/** Passes for a crate, used and peeked through as the crate allows, and by no role. */
const pass = new Policy(module4.package, {
    name: "pass",
    relations: { crate: { subjects: [crate], grantedBy: null } },
    permissions: { use: through("crate", "open"), peek: through("crate", "peek") },
    reserved: ["use", "peek"],
});

/** The realms, in the universe. */
const wardedRealmTable = defineTable("example_realm", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The districts, each in its realm, with that realm as its home. */
const districtTable = defineTable("example_district", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    home: text("home").notNull(),
});

/** The vaults, with their keeper. */
const wardedVaultTable = defineTable("example_vault", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    keeper: text("keeper").notNull(),
    reach: text("reach").notNull().default("open"),
});

/** The tickets. */
const ticketTable = defineTable("example_ticket", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The zones, each in its realm or zone. */
const zoneTable = defineTable("example_zone", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The crates. */
const crateTable = defineTable("example_crate", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The passes. */
const passTable = defineTable("example_pass", {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
});

/** The mappings of every type to its table, open vaults and every crate propagated. */
const wardedMappings: TableMapping[] = [
    {
        policy: wardedRealm,
        table: wardedRealmTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
    },
    {
        policy: wardedDistrict,
        table: districtTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { home: { column: "home", scope: "universe" } },
    },
    {
        policy: wardedVault,
        table: wardedVaultTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { keeper: { column: "keeper", scope: "universe" } },
        propagated: { reach: "open" },
    },
    { policy: ticket, table: ticketTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    { policy: zone, table: zoneTable, id: "id", scope: "scope", attributes: {}, relations: {} },
    {
        policy: crate,
        table: crateTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {},
        propagated: {},
    },
    { policy: pass, table: passTable, id: "id", scope: "scope", attributes: {}, relations: {} },
];

/** Every policy of the scenario. */
const wardedPolicies = [wardedRealm, wardedDistrict, wardedVault, ticket, zone, crate, pass];

/** The users of the scenario, by name. */
const USERS = [
    "keeper",
    "realm-owner",
    "near-owner",
    "far-owner",
    "realm-warden",
    "far-warden",
    "stranger",
];

/** The realm. */
const crown = wardedRealm.reference("universe", "crown");
/** The district with the tickets. */
const near = wardedDistrict.reference("crown", "near");
/** The district beside it. */
const far = wardedDistrict.reference("crown", "far");

/** Open a database with the realm, its districts and their access rows. */
async function openRealm(environment: Environment) {
    // record the realm and its districts
    const storage = await TestDatabase.create(
        [
            ...accessTables,
            wardedRealmTable,
            districtTable,
            wardedVaultTable,
            ticketTable,
            zoneTable,
            crateTable,
            passTable,
        ],
        { environment, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const fixture = new TestAccess(storage.database, environment);
    await fixture.replicateScope(crown, wardedRealm);
    await fixture.replicateScope(near, wardedDistrict);
    await fixture.replicateScope(far, wardedDistrict);

    return { storage, fixture };
}

test("decide related permissions alike", async () => {
    // keep a vault in the realm and one in the far district, and a ticket in the near district for each
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const { storage, fixture } = await openRealm(environment);
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.insert(wardedRealmTable).values({ id: "crown", scope: "universe" });
        await transaction.insert(districtTable).values([
            { id: "near", scope: "crown", home: "crown" },
            { id: "far", scope: "crown", home: "crown" },
        ]);
        await transaction.insert(wardedVaultTable).values([
            { id: "royal", scope: "crown", keeper: "keeper" },
            { id: "sealed", scope: "crown", keeper: "keeper", reach: "closed" },
            { id: "local", scope: "far", keeper: "keeper" },
        ]);
        await transaction.insert(ticketTable).values([
            { id: "upward", scope: "near" },
            { id: "unreached", scope: "near" },
            { id: "sideways", scope: "near" },
        ]);
    });

    // bind an owner on each scope, guard the realm and the far district, and relate each ticket to a vault
    const upward = ticket.reference("near", "upward");
    const unreached = ticket.reference("near", "unreached");
    const sideways = ticket.reference("near", "sideways");
    await fixture.replicateOwner(crown, user("realm-owner"));
    await fixture.replicateOwner(near, user("near-owner"));
    await fixture.replicateOwner(far, user("far-owner"));
    await fixture.replicateRelationship(crown, "warden", user("realm-warden"), 0);
    await fixture.replicateRelationship(far, "warden", user("far-warden"), 0);
    await fixture.replicateRelationship(
        upward,
        "vault",
        wardedVault.reference("crown", "royal"),
        0,
    );
    await fixture.replicateRelationship(
        unreached,
        "vault",
        wardedVault.reference("crown", "sealed"),
        0,
    );
    await fixture.replicateRelationship(
        sideways,
        "vault",
        wardedVault.reference("far", "local"),
        0,
    );

    // decide a permission in memory and in SQL, reporting a disagreement between the two
    const authorizer = new Authorizer(wardedPolicies, wardedMappings);
    const snapshot = database.snapshot();
    const permits = async (target: ObjectReference, name: string, id: string) => {
        const asked = { ...target, name };
        const isTicket = target.type === ticket.definition.name;
        const table = isTicket ? ticketTable : districtTable;
        const context = AccessContext.of(Caller.of(user(id)), simulation.clock.now());
        const access = await authorizer.resolve(
            snapshot,
            isTicket ? target.scope : target.id,
            context,
        );
        const memory = await authorizer.check(snapshot, asked, target, access);
        const isPermitted = await isListed(authorizer, snapshot, asked, access, table, target.id);

        return [id, memory.isAllowed === isPermitted ? isPermitted : "disagree"] as const;
    };
    const decideAll = async (target: ObjectReference, name: string) =>
        Object.fromEntries(await Promise.all(USERS.map((id) => permits(target, name, id))));

    // use the upward ticket as the realm's vault opens: its keeper, the realm's owner and warden
    expect(await decideAll(upward, "use")).toEqual({
        keeper: true,
        "realm-owner": true,
        "near-owner": false,
        "far-owner": false,
        "realm-warden": true,
        "far-warden": false,
        stranger: false,
    });

    // refuse everyone a ticket for the realm's sealed vault, which the realm propagates to no district
    const refused = {
        keeper: false,
        "realm-owner": false,
        "near-owner": false,
        "far-owner": false,
        "realm-warden": false,
        "far-warden": false,
        stranger: false,
    };
    expect(await decideAll(unreached, "use")).toEqual(refused);

    // refuse everyone the sideways ticket, whose vault is off its chain, as a replica of it would
    expect(await decideAll(sideways, "use")).toEqual({
        keeper: false,
        "realm-owner": false,
        "near-owner": false,
        "far-owner": false,
        "realm-warden": false,
        "far-warden": false,
        stranger: false,
    });

    // rule the near district as its home realm is guarded, refusing the district's owner
    expect(await decideAll(near, "rule")).toEqual({
        keeper: false,
        "realm-owner": true,
        "near-owner": false,
        "far-owner": false,
        "realm-warden": true,
        "far-warden": false,
        stranger: false,
    });
});

test("decide batches alike", async () => {
    // keep a ticket in the near district for a vault in the realm, which the realm's warden guards
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const { storage, fixture } = await openRealm(environment);
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction
            .insert(wardedVaultTable)
            .values({ id: "royal", scope: "crown", keeper: "keeper" });
        await transaction.insert(ticketTable).values({ id: "upward", scope: "near" });
    });
    const upward = ticket.reference("near", "upward");
    await fixture.replicateRelationship(crown, "warden", user("realm-warden"), 0);
    await fixture.replicateRelationship(
        upward,
        "vault",
        wardedVault.reference("crown", "royal"),
        0,
    );

    // check the ticket from the realm with its district covered, then with the far district as well
    const authorizer = new Authorizer(wardedPolicies, wardedMappings);
    const snapshot = database.snapshot();
    const context = AccessContext.of(Caller.of(user("realm-warden")), simulation.clock.now());
    const above = await authorizer.resolve(snapshot, crown.id, context);
    const inside = await authorizer.resolve(snapshot, near.id, context);
    const beside = await authorizer.resolve(snapshot, far.id, context);
    const tickets: Row[] = await database.select().from(ticketTable);
    const check = (below: ReadonlyMap<string, Access>) =>
        authorizer.checkRows(snapshot, ticket.permission("use"), above, tickets, below);
    const nearOnly = await check(new Map([["near", inside]]));
    const both = await check(
        new Map([
            ["near", inside],
            ["far", beside],
        ]),
    );

    // permit the ticket alike, as the realm's warden may open its vault
    expect(nearOnly).toEqual(both);
    expect([...nearOnly.permitted]).toEqual([0]);
});

test("decide nearest scope arrows", async () => {
    // keep a crate in an inner zone inside an outer one, and a pass for it in a zone inside the inner one
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const { storage, fixture } = await openRealm(environment);
    const { database } = storage;
    const outer = zone.reference("crown", "outer");
    const inner = zone.reference("outer", "inner");
    const core = zone.reference("inner", "core");
    await fixture.replicateScope(outer, zone);
    await fixture.replicateScope(inner, zone);
    await fixture.replicateScope(core, zone);
    await database.transaction(async (transaction) => {
        await transaction.insert(crateTable).values({ id: "box", scope: "inner" });
        await transaction.insert(passTable).values({ id: "key", scope: "core" });
    });
    const box = crate.reference("inner", "box");
    const key = pass.reference("core", "key");
    await fixture.replicateRelationship(key, "crate", box, 0);

    // guard each scope, and bind the realm's owner
    await fixture.replicateRelationship(crown, "warden", user("realm-warden"), 0);
    await fixture.replicateRelationship(outer, "warden", user("outer-warden"), 0);
    await fixture.replicateRelationship(inner, "warden", user("inner-warden"), 0);
    await fixture.replicateOwner(crown, user("realm-owner"));

    // decide a permission on the crate and the pass in memory and in SQL, for a user or a resident
    const authorizer = new Authorizer(wardedPolicies, wardedMappings);
    const snapshot = database.snapshot();
    const permits = async (target: ObjectReference, name: string, caller: string) => {
        const asked = { ...target, name };
        const table = target.type === crate.definition.name ? crateTable : passTable;
        const resident = principal.installation.reference(caller.replace("-resident", ""), "app");
        const context = caller.endsWith("-resident")
            ? AccessContext.of(
                  {
                      ...Caller.of(resident),
                      groups: [
                          {
                              ...zone.reference(
                                  caller === "inner-resident" ? "outer" : "crown",
                                  caller.replace("-resident", ""),
                              ),
                              relation: "contained",
                          },
                      ],
                  },
                  simulation.clock.now(),
              )
            : AccessContext.of(Caller.of(user(caller)), simulation.clock.now());
        const access = await authorizer.resolve(snapshot, target.scope, context);
        const memory = await authorizer.check(snapshot, asked, target, access);
        const isPermitted = await isListed(authorizer, snapshot, asked, access, table, target.id);

        return [caller, memory.isAllowed === isPermitted ? isPermitted : "disagree"] as const;
    };
    const decideAll = async (target: ObjectReference, name: string, callers: readonly string[]) =>
        Object.fromEntries(
            await Promise.all(callers.map((caller) => permits(target, name, caller))),
        );
    const wardens = ["inner-warden", "outer-warden", "realm-warden", "realm-owner", "stranger"];
    const residents = ["inner-resident", "outer-resident"];

    // open the crate as its nearest scope's warden or the realm's owner, directly and through the pass
    const opening = {
        "inner-warden": true,
        "outer-warden": false,
        "realm-warden": false,
        "realm-owner": true,
        stranger: false,
    };
    expect(await decideAll(box, "open", wardens)).toEqual(opening);
    expect(await decideAll(key, "use", wardens)).toEqual(opening);

    // peek into the crate as a resident of its nearest scope only, directly and through the pass
    const peeking = { "inner-resident": true, "outer-resident": false };
    expect(await decideAll(box, "peek", residents)).toEqual(peeking);
    expect(await decideAll(key, "peek", residents)).toEqual(peeking);
});

test("grant nothing through absent types", async () => {
    // keep a ticket related to a vault, in a database that stores tickets but no vaults
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const { storage, fixture } = await openRealm(environment);
    const { database } = storage;
    await database.transaction(async (transaction) => {
        await transaction.insert(wardedRealmTable).values({ id: "crown", scope: "universe" });
        await transaction
            .insert(districtTable)
            .values({ id: "near", scope: "crown", home: "crown" });
        await transaction.insert(ticketTable).values({ id: "upward", scope: "near" });
    });
    const upward = ticket.reference("near", "upward");
    await fixture.replicateOwner(crown, user("realm-owner"));
    await fixture.replicateRelationship(
        upward,
        "vault",
        wardedVault.reference("crown", "royal"),
        0,
    );

    // decide the ticket's use, which goes through the vault, with every policy declared but no vault table
    const stored = wardedMappings.filter((mapping) => mapping.policy !== wardedVault);
    const authorizer = new Authorizer(wardedPolicies, stored);
    const snapshot = database.snapshot();
    const permits = async (id: string) => {
        const asked = { ...upward, name: "use" };
        const context = AccessContext.of(Caller.of(user(id)), simulation.clock.now());
        const access = await authorizer.resolve(snapshot, upward.scope, context);
        const memory = await authorizer.check(snapshot, asked, upward, access);
        const isPermitted = await isListed(
            authorizer,
            snapshot,
            asked,
            access,
            ticketTable,
            upward.id,
        );

        return [memory.isAllowed, isPermitted];
    };

    // refuse the keeper and the realm's owner, whose access would go through the vault
    expect({ keeper: await permits("keeper"), owner: await permits("realm-owner") }).toEqual({
        keeper: [false, false],
        owner: [false, false],
    });
});

/** Declare a leaf whose owner field decides the given permissions, answering its authorizer. */
function declareLeaf(
    permissions: Record<string, AccessExpression>,
    reserved: string[],
): () => Authorizer {
    // follow the parent's read, then the given permissions
    const all: Record<string, AccessExpression> = {
        follow: through("parent", "read"),
        ...permissions,
    };
    const leaf = new Policy(module1.package, {
        name: "leaf",
        relations: {
            parent: { subjects: [node], grantedBy: null },
            owner: { subjects: [principal.user] },
        },
        permissions: all,
        reserved,
    });

    // store the owner in a field
    const mapping: TableMapping = {
        policy: leaf,
        table: item,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: {
            parent: { column: "parent" },
            owner: { column: "owner", scope: "universe" },
        },
    };

    return () => new Authorizer([...policies, leaf], [...mappings, mapping]);
}

/** Refuse the given permissions of one actor, as the schema does. */
function refusedActor(...permissions: string[]): Error {
    return AccessError.of(
        "DECLARATION_BROKEN",
        `roles cannot grant permissions of one actor: reserve '${permissions.join("', '")}'`,
    );
}

test("decide a nested type's permission across a scope", async () => {
    // store a folder in an organization, with leaves in its documents
    await using simulation = testSimulation();
    const environment = simulation.environment("access");
    const storage = await TestDatabase.create(fixtureDatabase, {
        environment: environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const example = org.reference("universe", "example");
    const plans = folder.reference("example", "plans");
    const replicas = new TestAccess(database, environment);
    await replicas.replicateScope(example, org);
    await replicas.replicateScope(plans, folder);
    const leaves = defineTable("example_leaf", {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        parent: text("parent").notNull(),
    });
    const leaf = new Policy(module1.package, {
        name: "leaf",
        relations: { parent: { subjects: [document], grantedBy: null } },
        permissions: { read: through("parent", "read") },
    });
    const authorizer = new Authorizer(
        [org, folder, document, leaf],
        [
            documentMapping,
            {
                policy: leaf,
                table: leaves,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { parent: { column: "parent" } },
            },
        ],
    );

    // ask for carol through an app her grant lets read everything
    const context = {
        ...AccessContext.of(Caller.of(people.carol), 1000),
        actors: [principal.installation.reference("plans", "notes")],
        grants: [Identifier.create("grant", environment)],
        permissions: [{ permission: "*" as const }],
    };
    const access = await authorizer.resolve(database.snapshot(), "plans", context);
    const decision = await authorizer.check(
        database.snapshot(),
        leaf.permission("read"),
        plans,
        access,
    );

    expect(decision).toEqual({ isAllowed: false });
});

/** List the containment sets a principal's universe vouches: one per scope enclosing it. */
async function vouched(snapshot: Snapshot, subject: Subject): Promise<Subject[]> {
    const chain = await Scope.chain(snapshot, subject.scope);

    return chain
        .filter(({ object }) => object.id !== Scope.universe.id)
        .map(({ object }) => ({ ...object, relation: "contained" }));
}
