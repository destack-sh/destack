import type { Environment } from "@destack/environment";
import { testSimulation, testEvents, serversOf, testIdentity } from "../test/index.ts";
import { users, userContext } from "../../tests/fixture/user.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    principal,
    AccessError,
    through,
    Policy,
    relation,
    Caller,
    anyone,
    none,
    accessRelationship,
    Relationship,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase, Table, defineTable, text } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { type JsonObject, present, schema, Identifier, Uuid } from "@destack/schema";
import {
    subjectContext,
    type SubjectContextOptions,
    testCallKey,
    testKeys,
} from "@destack/object/test";
import { RequestId, Scope, type Subject } from "@destack/sync";
import { relationship, tablesOf, defineObject, field } from "../index.ts";
import { space, spacePrincipal, openSpace } from "../test/space.ts";
import objectPackage from "../package.ts";
import { BuildLayer } from "@destack/package/manifest";
import { MemoryBuild } from "@destack/package/manifest";
import { ResourceContext } from "@destack/resource/context";
import { definePackage } from "@destack/object";
import type { ServerContext } from "@destack/object/workload";
import { defineServer, ObjectStore } from "./index.ts";
import { spaceId } from "../../tests/fixture/device.ts";
import { argument, plural, t } from "@destack/locale";
import { TestRemote } from "../test/publisher.ts";
import { PackageVersion, Distribution } from "@destack/package";
import { Authorizer } from "@destack/access/authorizer";
import { Health } from "./health.ts";
import { Procedure } from "../procedure/index.ts";
import { createClient } from "../client/index.ts";
import { implement } from "./handler.ts";
import { Server } from "./http.ts";
import type { RequestContext } from "./context.ts";
import { fixturePackage, hosting } from "../test/fixture.ts";

/** The space whose access the checks decide. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000041");

/** Alice, the owner of the space. */
const alice = principal.user.reference(Scope.universe.id, users.alice);
/** Bob, who reads the space. */
const bob = principal.user.reference(Scope.universe.id, users.bob);
/** Carol, who has no access. */
const carol = principal.user.reference(Scope.universe.id, users.carol);

test("check access under a grant", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { storage, store, object } = await serveSpace(world);

    // check as alice, as bob, and as a token acting for alice under a grant to read the space
    const token = principal.client.reference(Scope.universe.id, "client-alice");
    const granted = await new TestAccess(storage.database, world).replicateGrant(alice, token, [
        { permission: space.permission("read"), scope: SPACE_ID },
    ]);
    const delegated = { actors: [token], grants: [granted] };
    const check = async (
        caller: Subject,
        subject: Subject,
        permission: string,
        isDelegated = false,
    ) => {
        // answer the decision, or the refusal
        const pending = store.query(
            subjectContext(caller, SPACE_ID, {
                environment: world,
                ...(isDelegated ? delegated : {}),
            }).access(),
            relationship.call("check", { scope: SPACE_ID, subject, permission, object }),
        );
        const refused = await refusal(pending);

        return refused === "done" ? await pending : refused;
    };
    const checks = {
        aliceShare: await check(alice, alice, "manage"),
        bobRead: await check(bob, bob, "read"),
        bobShare: await check(bob, bob, "manage"),
        bobAsksAlice: await check(bob, alice, "read"),
        aliceAsksBob: await check(alice, bob, "read"),
        aliceAsksCarol: await check(alice, carol, "read"),
        tokenRead: await check(alice, alice, "read", true),
        tokenShare: await check(alice, alice, "manage", true),
        tokenAsksBob: await check(alice, bob, "read", true),
        unknown: await check(alice, alice, "edit"),
    };

    // answer the caller's access, limit the token to its grant, and let only grantors ask for others
    const needsShare = [
        "FORBIDDEN",
        "CHECK_DENIED",
        "access check of space is forbidden: checking another subject's access needs 'manage'",
    ];
    expect(checks).toEqual({
        aliceShare: { isAllowed: true },
        bobRead: { isAllowed: true },
        bobShare: { isAllowed: false },
        bobAsksAlice: needsShare,
        aliceAsksBob: { isAllowed: true },
        aliceAsksCarol: { isAllowed: false },
        tokenRead: { isAllowed: true },
        tokenShare: { isAllowed: false },
        tokenAsksBob: needsShare,
        unknown: [
            "BAD_REQUEST",
            "PERMISSION_INVALID",
            "permission 'edit' is invalid: unknown to space",
        ],
    });
});

test("look up subjects by page", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const { storage, store, object } = await serveSpace(world);
    const lookup = (
        caller: Subject,
        cursor?: string,
        delegated?: Omit<SubjectContextOptions, "environment">,
    ) =>
        store.query(
            subjectContext(caller, SPACE_ID, { environment: world, ...delegated }).access(),
            relationship.call("lookup", {
                scope: SPACE_ID,
                object,
                permission: "read",
                type: principal.user.typeReference,
                limit: 1,
                ...(cursor === undefined ? {} : { cursor }),
            }),
        );

    // list the readers as alice, a page at a time, and refuse carol, who cannot see them
    const first = await lookup(alice);
    const second = await lookup(alice, first.cursor ?? undefined);
    const needsMembers = [
        "FORBIDDEN",
        "LOOKUP_DENIED",
        "lookup of 'read' on space is forbidden: needs 'members' on space",
    ];

    // let alice's apps act for her, as far as the space grants each
    const access = new TestAccess(storage.database, world);
    const app = async (name: string, permissions: readonly "members"[]) => {
        const installation = principal.installation.reference(SPACE_ID, name);
        const given = (permission: "members") => ({
            permission: space.permission(permission),
            scope: SPACE_ID,
        });
        const grant = await access.replicateGrant(alice, installation, [given("members")]);
        await access.replicateGrant(
            spacePrincipal(SPACE_ID),
            installation,
            permissions.map(given),
            undefined,
            undefined,
            "actors",
        );

        return lookup(alice, undefined, { actors: [installation], grants: [grant] });
    };

    // list them as an app the space grants members, and refuse one it grants nothing
    expect({
        pages: [first.items, second.items, second.cursor],
        carol: await refusal(lookup(carol)),
        members: (await app("tasks", ["members"])).items,
        nothing: await refusal(app("notes", [])),
    }).toEqual({
        pages: [[alice], [bob], null],
        carol: needsMembers,
        members: [alice],
        nothing: needsMembers,
    });
});

test("list and revoke relationships", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the universe, where the space's row and its relationships live
    const { store } = await serveSpace(world, Scope.universe.id);
    const list = (caller: Subject) =>
        store.query(
            subjectContext(caller, SPACE_ID, { environment: world }).access(),
            relationship.call("list", {
                scope: Scope.universe.id,
                where: { object: { id: SPACE_ID } },
            }),
        );
    const listed = async (caller: Subject) =>
        (await list(caller)).items
            .map((row) => [row.relation ?? "owner", row.subject.id])
            .toSorted((left, right) => left.join(" ").localeCompare(right.join(" ")));

    // list the space's relationships as alice, bob and carol
    const lists = {
        alice: await listed(alice),
        bob: await listed(bob),
        carol: await listed(carol),
    };

    // revoke bob's reading as carol, who cannot see it, as bob, who may not grant it, and as alice
    const reading = (await list(alice)).items.find((row) => row.relation === "reader");
    const revoke = (caller: Subject) =>
        refusal(
            store.mutate(subjectContext(caller, SPACE_ID, { environment: world }).access(), {
                id: RequestId.create(store.environment),
                calls: [
                    relationship.call("delete", {
                        scope: Scope.universe.id,
                        id: present(reading, "bob's reading").id,
                    }),
                ],
            }),
        );
    const both = [
        ["owner", users.alice],
        ["reader", users.bob],
    ];
    expect({
        lists,
        carol: await revoke(carol),
        bob: await revoke(bob),
        alice: await revoke(alice),
        after: await listed(alice),
    }).toEqual({
        lists: { alice: both, bob: both, carol: [] },
        carol: [
            "NOT_FOUND",
            "OBJECT_NOT_FOUND",
            `relationship '${present(reading, "bob's reading").id}' not found`,
        ],
        bob: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.manage' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-000000000101' cannot manage space 'universe/space-01996ab0-0000-7000-8000-000000000041'",
        ],
        alice: "done",
        after: [["owner", users.alice]],
    });
});

test("touch a relationship once", async () => {
    // relate carol to alice's space as a reader by touch, twice, as alice
    const world = testSimulation().environment("test");
    const { store, object } = await serveSpace(world, Scope.universe.id);
    const touch = async () => {
        const [touched] = await store.mutate(
            subjectContext(alice, SPACE_ID, { environment: world }).access(),
            {
                id: RequestId.create(store.environment),
                calls: [
                    relationship.call("touch", {
                        object,
                        relation: "reader",
                        subject: carol,
                    }),
                ],
            },
        );

        return schema.looseObject({ id: schema.string() }).parse(touched).id;
    };
    const first = await touch();
    const second = await touch();

    // keep the one relationship the first touch created
    const readers = await store.query(
        subjectContext(alice, SPACE_ID, { environment: world }).access(),
        relationship.call("list", {
            scope: Scope.universe.id,
            where: { object: { id: SPACE_ID }, relation: "reader", subject: { id: carol.id } },
        }),
    );
    expect([second, readers.items.map((row) => row.id)]).toEqual([first, [first]]);
});

test("unshare a subject's every relationship", async () => {
    // relate carol to alice's space as a reader and an editor
    const world = testSimulation().environment("test");
    const { store, object } = await serveSpace(world, Scope.universe.id);
    const call = async (caller: Subject, name: "touch" | "unshare", input: JsonObject) =>
        await store.mutate(subjectContext(caller, SPACE_ID, { environment: world }).access(), {
            id: RequestId.create(store.environment),
            calls: [relationship.call(name, { object, subject: carol, ...input })],
        });
    await call(alice, "touch", { relation: "reader" });
    await call(alice, "touch", { role: Role.EDITOR });

    // refuse bob, who may not share the space, whether or not the subject has access
    const stranger = principal.user.reference("universe", Identifier.create("user", world));
    const forbidden = [
        await refusal(call(bob, "unshare", {})),
        await refusal(call(bob, "unshare", { subject: stranger })),
    ];

    // remove the role alone, then what is left, then nothing
    const counts = [];
    for (const input of [{ role: Role.EDITOR }, {}]) {
        const [removed] = await call(alice, "unshare", input);
        counts.push(schema.array(schema.unknown()).parse(removed).length);
    }
    const missing = await refusal(call(alice, "unshare", {}));

    expect({
        forbidden: forbidden.map(([status, code]) => [status, code]),
        counts,
        missing,
    }).toEqual({
        forbidden: [
            ["FORBIDDEN", "PERMISSION_DENIED"],
            ["FORBIDDEN", "PERMISSION_DENIED"],
        ],
        counts: [1, 1],
        missing: [
            "NOT_FOUND",
            "OBJECT_NOT_FOUND",
            `relationship of user '${carol.id}' on space '${SPACE_ID}' not found`,
        ],
    });
});

test("leave a space as the person named on it", async () => {
    // relate carol to alice's space as a reader and an editor
    const world = testSimulation().environment("test");
    const { storage, store, object } = await serveSpace(world, Scope.universe.id);
    const call = async (
        caller: Subject,
        name: "touch" | "leave",
        input: JsonObject,
        limits: Pick<SubjectContextOptions, "actors" | "grants"> = {},
    ) => {
        const context = subjectContext(caller, SPACE_ID, { environment: world, ...limits });

        return await store.mutate(context.access(), {
            id: RequestId.create(store.environment),
            calls: [relationship.call(name, { object, ...input })],
        });
    };
    await call(alice, "touch", { subject: carol, relation: "reader" });
    await call(alice, "touch", { subject: carol, role: Role.EDITOR });

    // refuse a token acting for carol under a grant to read the space alone
    const token = principal.client.reference(Scope.universe.id, "client-carol");
    const granted = await new TestAccess(storage.database, world).replicateGrant(carol, token, [
        { permission: space.permission("read"), scope: SPACE_ID },
    ]);
    const limits = { actors: [token], grants: [granted] };
    const limited = await refusal(call(carol, "leave", {}, limits));

    // leave as carol through the role alone, then what is left, then nothing
    const counts = [];
    for (const input of [{ role: Role.EDITOR }, {}]) {
        const [left] = await call(carol, "leave", input);
        counts.push(schema.array(schema.unknown()).parse(left).length);
    }
    const again = await refusal(call(carol, "leave", {}));

    // refuse alice, the last owner
    const last = await refusal(call(alice, "leave", {}));

    expect({ limited: limited.slice(0, 2), counts, again, last }).toEqual({
        limited: ["FORBIDDEN", "PERMISSION_DENIED"],
        counts: [1, 1],
        again: ["NOT_FOUND", "RELATIONSHIP_NOT_FOUND", "relationship not found"],
        last: [
            "PRECONDITION_FAILED",
            "RELATIONSHIP_BLOCKED",
            `cannot remove 'owner' of space '${SPACE_ID}': the last one`,
        ],
    });
});

/** Serve a private space of alice, read by bob, with its relationships, as one partition. */
async function serveSpace(world: Environment, partition?: string) {
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { relationship }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());

    // create a private space of alice, read by bob
    const object = space.reference(Scope.universe.id, SPACE_ID);
    const fixture = new TestAccess(storage.database, world);
    await fixture.replicateScope(object, space.policy);
    await fixture.replicateOwner(object, alice);
    await fixture.replicateRelationship(object, "reader", bob);
    await storage.database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values(
                Table.completeRow(
                    space.table,
                    Table.values(space.table, {
                        id: SPACE_ID,
                        scope: Scope.universe.id,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        ...(partition === undefined ? {} : { partitions: [partition] }),
        principal: spacePrincipal(SPACE_ID),
        servers: serversOf([relationship]),
        policies: [space],
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: relationship.package },
    });

    return { storage, store, object };
}

/** The installation serving the probes in the space. */
const INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-000000000051");

/** Probes answering whom their code acts as when it acts for its space. */
const probe = defineObject(
    {
        name: "probe",
        plural: "probes",
        title: t`${plural(argument("count"), { one: "probe", other: "probes" })}`,
        scope: space,
        fields: {},
        access: {
            permissions: { read: through("scope", "read") },
        },
    },
    (method) => ({
        acting: method.query({
            title: t`Acting`,
            permission: "read",
            target: "scope",
            output: schema.object({
                subject: schema.string(),
                actors: schema.array(schema.string()),
                grant: schema.string().nullable(),
            }),
        }),
    }),
).implement({
    methods: {
        acting: async (context) => {
            // answer who acts for the space
            const acting = await context.delegated();

            return {
                subject: acting.subject.id,
                actors: acting.actors.map((actor) => actor.id),
                grant: acting.grants.at(-1) ?? null,
            };
        },
    },
});

/** The package of the probes. */
const probes = definePackage({
    ...testIdentity,
    objects: [probe],
});

test("act by installation delegation", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the probes in a public space as its installation
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { space, probe }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const server: ServerContext = {
        installation: INSTALLATION,
        name: "probes",
        scope: spaceId,
        build: await MemoryBuild.write(
            new Map(),
            { role: "app", package: probe.package },
            world.crypto,
        ),
        environment: world,
        resources: new ResourceContext(),
        fetch: (sent) => Promise.reject(new Error(`the probes reach no '${sent.url}'`)),
        url: "https://probes--home.test",
        universe: "https://destack.test",
        remote: TestRemote.of({
            request: async () => {},
            stream: () => {
                throw new TypeError("the fixture streams no replicas");
            },
        }),
        dependencies: async () => [],
        distribution: new Distribution([], new Set()),
        layer: BuildLayer.empty(world.telemetry),
        settings: {},
        keys: await testKeys(world),
        connect: () => {
            throw new TypeError("the fixture reaches no installation");
        },
        at: () => {
            throw new TypeError("the fixture fetches no address");
        },
    };
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        server,
        servers: [
            {
                kind: "installation",
                implementation: defineServer(probes, { types: [probe] }),
                server,
            },
        ],
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: probe.package },
    });

    // ask whom the code acts as, before and after the space grants its installation reading
    const ask = () =>
        store
            .query(store.as(probe), probe.call("acting", { spaceId }))
            .catch((error: unknown) =>
                AccessError.is(error) ? `${error.reason}: ${error.message}` : Promise.reject(error),
            );
    const before = await ask();
    const installation = principal.installation.reference(spaceId, INSTALLATION);
    const grant = await new TestAccess(database, world).replicateGrant(
        principal.space.reference(Scope.universe.id, spaceId),
        installation,
        [{ permission: probe.permission("read") }],
    );

    // refuse acting for the space without a grant, then act as the space with the installation acting
    expect([before, await ask()]).toEqual([
        `GRANT_DENIED: space '${spaceId}' is forbidden: missing grant for installation '${INSTALLATION}'`,
        { subject: spaceId, actors: [INSTALLATION], grant: grant.id },
    ]);
});

/** The authentication renaming a vault requires. */
const RECENT = { assurance: 2, maxAge: 10 * 60 * 1000 };

test("challenge elevated procedures", async () => {
    const world = testSimulation().environment("test");
    // declare a vault its owner renames after recent strong authentication
    const module = {
        package: { id: hosting.package.id, name: "@example/vault", version: "2026.9.0" },
    };
    const vault = new Policy(module.package, {
        name: "vault",
        relations: { owner: { subjects: [principal.user] } },
        permissions: { write: relation("owner") },
        reserved: ["write"],
        elevated: { write: RECENT },
    });
    const spacePolicy = new Policy(module.package, { name: "space", permissions: {}, scope: true });
    const vaults = defineTable("vault", {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        owner: text("owner").notNull(),
    });
    const authorizer = new Authorizer(
        [vault, spacePolicy],
        [
            {
                policy: vault,
                table: vaults,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { owner: { column: "owner", scope: "universe" } },
            },
        ],
    );

    // open a database for alice's vault
    const storage = await TestDatabase.create(
        tablesOf({ packages: [], follows: [], tables: [vaults] }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await new TestAccess(storage.database, world).replicateScope(
        {
            packageId: hosting.package.id,
            type: "space",
            scope: "universe",
            id: hosting.scope,
        },
        spacePolicy,
    );
    await storage.database
        .insert(vaults)
        .values(
            Table.completeRow(
                vaults,
                Table.values(vaults, { id: "main", scope: hosting.scope, owner: "alice" }),
            ),
        );

    // serve renaming with the permission
    const procedures = {
        rename: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: vault.permission("write"),
            audit: false,
        })
            .route({ method: "POST", path: "/vaults/{id}/rename" })
            .input(schema.object({ id: schema.string() }))
            .output(schema.string()),
    };
    const implementation = implement(procedures).$context<RequestContext>();
    let level = 1;
    await using server = Server.start({
        environment: world,
        ...hosting,
        health: new Health("vault", world.telemetry),
        drainTimeout: 100,
        authenticate: async () => {
            const subject = principal.user.reference("universe", "alice");
            const now = world.clock.now();

            return {
                caller: Caller.of(subject),
                credential: {
                    kind: "session",
                    id: "alice",
                    audience: hosting.package.id,
                    scope: hosting.scope,
                    verifiedAt: now,
                    expiresAt: now + 60_000,
                    assurance: { level, authenticatedAt: now },
                },
            };
        },
        router: implementation.router({
            rename: implementation.rename.handler(({ context }) => {
                // read the target the decision ran on
                if (context.target === undefined) {
                    throw new TypeError("a call requiring a permission has a target");
                }

                return context.target.id;
            }),
        }),
        access: {
            authorizer,
            database: storage.database,
            environment: world,
            within: async () => [],
            target: async ({ input }) =>
                vault.reference(
                    hosting.scope,
                    schema.object({ id: schema.string() }).parse(input).id,
                ),
        },
    });
    const client = createClient(
        { router: procedures },
        {
            url: "https://vault.test",
            fetch: (request) => server.fetch(request),
        },
        world,
    );

    // challenge a single factor and rename after elevation
    await expect(client.rename({ id: "main" })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
        status: 401,
        message: "authentication required: authentication assurance is too low",
        data: RECENT,
    });
    level = 2;
    expect(await client.rename({ id: "main" })).toBe("main");
});

/** Rooms, a public scope type besides spaces. */
const room = defineObject({
    name: "room",
    plural: "rooms",
    title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
    scope: "universe",
    fields: {},
    container: "scope",
    access: {
        relations: { reader: { subjects: [anyone.all()] } },
        permissions: { read: relation("reader") },
    },
});

/** Desks in rooms. */
const desk = defineObject({
    name: "desk",
    plural: "desks",
    title: t`${plural(argument("count"), { one: "desk", other: "desks" })}`,
    scope: room,
    fields: {},
    access: {
        permissions: { read: none() },
    },
});

/** Documents shared one at a time with their readers. */
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            relations: { reader: { subjects: [principal.user] } },
            permissions: { read: relation("reader"), write: none() },
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

test("show private spaces to object readers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId, "private");

    // share one of two documents with alice
    const now = world.clock.now();
    const shared = Identifier.create("document", world);
    const other = Identifier.create("document", world);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values(
                [
                    { id: shared, title: "Plan" },
                    { id: other, title: "Budget" },
                ]
                    .map((row) => ({
                        ...row,
                        scope: spaceId,
                        createdAt: now,
                        updatedAt: now,
                    }))
                    .map((each) =>
                        Table.completeRow(document.table, Table.values(document.table, each)),
                    ),
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: schema
                                .identifier("relationship")
                                .parse(`relationship-${Uuid.v7(world)}`),
                            object: document.reference(spaceId, shared),
                            relation: "reader",
                            subject: principal.user.reference("universe", users.alice),
                            createdAt: now,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );

    // serve the documents to the user each call refers to, through the delegates it lists
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: document.package,
        },
    });
    let context = userContext(users.alice, spaceId, { environment: world });
    const attempts = () =>
        Promise.all([
            outcome(
                store
                    .query(context.access(), document.call("get", { spaceId: spaceId, id: shared }))
                    .then((row) => ({ id: row.id, title: row.title })),
            ),
            outcome(
                store
                    .query(context.access(), document.call("list", { spaceId: spaceId }))
                    .then((page) => page.items.map((item) => item.title)),
            ),
            outcome(
                store.query(
                    context.access(),
                    document.call("get", { spaceId: spaceId, id: other }),
                ),
            ),
            outcome(
                store
                    .mutate(context.access(), {
                        id: RequestId.create(world),
                        calls: [
                            document.call("update", {
                                spaceId: spaceId,
                                id: shared,
                                title: "Draft",
                            }),
                        ],
                    })
                    .then(([written]) => written),
            ),
        ]);

    // let alice read and list her document, find nothing else, and forbid her writes to it
    const read = await attempts();
    expect(read).toEqual([{ id: shared, title: "Plan" }, ["Plan"], "NOT_FOUND", "FORBIDDEN"]);

    // find nothing at all for a stranger: no document, and no scope to list or write in
    context = userContext(users.bob, spaceId, { environment: world });
    expect(await attempts()).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);

    // answer a stranger's listing of the space exactly as a listing of a space nobody created
    const missing = `space-${Uuid.v7(world)}`;
    const list = (id: string) =>
        refusal(store.query(context.access(), document.call("list", { spaceId: id })));
    expect([await list(spaceId), await list(missing)]).toEqual([
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${spaceId}' not found`],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${missing}' not found`],
    ]);

    // refuse a delegate whose grant gives delete alone
    const delegate = principal.installation.reference(spaceId, `installation-${Uuid.v7(world)}`);
    const access = new TestAccess(storage.database, world);
    await access.approve(delegate);
    const granted = await access.replicateGrant(
        principal.user.reference("universe", users.alice),
        delegate,
        [{ permission: document.permission("delete"), scope: spaceId }],
    );
    context = userContext(users.alice, spaceId, {
        environment: world,
        actors: [delegate],
        grants: [granted],
    });
    expect((await attempts()).slice(0, 3)).toEqual(["FORBIDDEN", "FORBIDDEN", "NOT_FOUND"]);
});

test("find nothing outside the scope", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document, desk }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;

    // insert a room anyone reads
    const roomId = schema.identifier("room").parse(`room-${Uuid.v7(world)}`);
    const object = room.reference(Scope.universe.id, roomId);
    await new TestAccess(database, world).replicateScope(object, room.policy);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: schema
                                .identifier("relationship")
                                .parse(`relationship-${Uuid.v7(world)}`),
                            object,
                            relation: "reader",
                            subject: anyone.reference("*", "*"),
                            createdAt: 0,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );

    // serve documents and desks to alice, unpinned to any scope
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document, desk]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: document.package,
        },
    });
    const context = userContext(users.alice, undefined, { environment: world });

    // list the room's desks and find no documents there
    const desks = await store.query(context.access(), desk.call("list", { roomId }));
    expect(
        await refusal(store.query(context.access(), document.call("list", { spaceId: roomId }))),
    ).toEqual(["NOT_FOUND", "TYPE_NOT_FOUND", `'documents' in scope '${roomId}' not found`]);
    expect(desks.items).toEqual([]);
});

/** Settle a call as its result, or as the code of its failure. */
async function outcome(called: Promise<unknown>): Promise<unknown> {
    const refused = await refusal(called);

    return refused === "done" ? await called : refused[0];
}
