import { testSimulation } from "../test/index.ts";
import { TestAccess } from "@destack/access/test";
import { Scope, Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Identifier, schema } from "@destack/schema";
import { PackageId, PackageVersion } from "@destack/package";
import { ResourceContext } from "@destack/resource/context";
import { Deadline } from "@destack/environment";
import {
    Policy,
    resource,
    relation,
    union,
    AccessContext,
    type Authentication,
    Caller,
    principal,
    accessTables,
    Authorization,
    Relationship,
} from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { boolean, defineTable, eq, text, Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Jwt, KeyPair } from "@destack/identity";
import { TokenIssuer, type TokenTrust, TokenVerifier } from "@destack/access/token";
import { Health } from "./health.ts";
import { CallError } from "../error/index.ts";
import { Procedure, eventIterator } from "../procedure/index.ts";
import { createClient } from "../client/index.ts";
import { implement } from "./handler.ts";
import { Server } from "./http.ts";
import { ACCESS_HEADER, RequestContext } from "./context.ts";
import { authenticateUser, fixturePackage, hosting, authenticateByName } from "../test/fixture.ts";
import { tablesOf } from "../index.ts";

test.each(["universe", "host-local", "account-personal", "space-personal"])(
    "enforce the configured %s authorization scope",
    async (scope) => {
        // run in a world of its own
        const world = testSimulation().environment("test");

        // serve one procedure in every scope
        const definition = {
            read: Procedure.of({
                package: PackageVersion.of(fixturePackage),
                authentication: "identity",
                permission: {
                    principals: [principal.user, principal.machine, principal.installation],
                },
                audit: false,
            })
                .route({ method: "GET", path: "/scope" })
                .output(schema.string()),
        };
        const implementation = implement(definition).$context<RequestContext>();
        let credentialScope = scope;
        await using server = Server.start({
            environment: world,
            ...hosting,
            scopes: [scope],
            health: new Health("scope", world.telemetry),
            drainTimeout: 100,
            authenticate: async () => {
                const alice = authenticateUser("alice", world.clock.now());

                return { ...alice, credential: { ...alice.credential, scope: credentialScope } };
            },
            router: implementation.router({
                read: implementation.read.handler(({ context }) => {
                    // read the scope the call runs in
                    if (context.scope === undefined) {
                        throw new TypeError("a scoped call has a scope");
                    }

                    return context.scope;
                }),
            }),
        });
        const client = createClient(
            { router: definition },
            {
                url: "https://fixture.test",
                fetch: (request) => server.fetch(request),
            },
            world,
        );

        // return the scope and reject credentials of another scope
        expect(await client.read()).toBe(scope);
        credentialScope = "another-scope";
        expect(await refusal(client.read())).toEqual([
            "UNAUTHORIZED",
            "AUDIENCE_UNAUTHENTICATED",
            "authentication required: caller authentication has a different audience or scope",
        ]);
    },
);

/** Hand over a user verified for a package until a time. */
function handed(name: string, audience: PackageId, expiresAt: number): Authentication {
    const user = authenticateUser(name, expiresAt - 60_000);

    return { ...user, credential: { ...user.credential, audience, expiresAt } };
}

test("serve handed-over callers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the caller's name to callers handed over by in-process code
    const definition = {
        me: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user] },
            audit: false,
        })
            .route({ method: "GET", path: "/me" })
            .output(schema.string()),
    };
    const implementation = implement(definition).$context<RequestContext>();
    const other = PackageId.parse("package-019f7480-0000-7000-8000-000000000009");
    await using server = Server.start({
        environment: world,
        ...hosting,
        authenticate: authenticateByName(world.clock),
        health: new Health("handed", world.telemetry),
        drainTimeout: 100,
        router: implementation.router({
            me: implementation.me.handler(({ context }) => Caller.sender(context.caller()).id),
        }),
    });
    const me = (authentication: Authentication) =>
        createClient(
            { router: definition },
            {
                url: "https://fixture.test",
                fetch: (request) => server.fetch(request, async () => authentication),
            },
            world,
        ).me();

    // answer a current caller verified for this package, refusing an expired one and one verified for another
    const later = world.clock.now() + 60000;
    expect({
        current: await me(handed("alice", hosting.package.id, later)),
        expired: await refusal(me(handed("bob", hosting.package.id, world.clock.now() - 1))),
        other: await refusal(me(handed("carol", other, later))),
    }).toEqual({
        current: "alice",
        expired: [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: caller authentication is not current",
        ],
        other: [
            "UNAUTHORIZED",
            "AUDIENCE_UNAUTHENTICATED",
            "authentication required: caller authentication has a different audience or scope",
        ],
    });
});

test("authorize bound callers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // place a folder inside a space
    const packageId = hosting.package.id;
    const spaceId = "space-019f7480-0000-7000-8000-000000000003";
    const folderId = "folder-019f7480-0000-7000-8000-000000000004";
    const module = { package: { id: packageId, name: "@example/folders", version: "2026.9.0" } };
    const space = new Policy(module.package, { name: "space", permissions: {}, scope: true });
    const folder = new Policy(module.package, { name: "folder", permissions: {}, scope: true });
    const storage = await TestDatabase.create(accessTables, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const fixture = new TestAccess(database, world);
    await fixture.replicateScope(
        { packageId, type: "space", scope: "universe", id: spaceId },
        space,
    );
    await fixture.replicateScope(
        { packageId, type: "folder", scope: spaceId, id: folderId },
        folder,
    );

    // call the space with a credential bound to it
    const alice = authenticateUser("alice", world.clock.now());
    const credential = { ...alice.credential, audience: packageId, scope: spaceId };
    const context = new RequestContext(new Request("https://fixture.test/"), {
        environment: world,
        audience: packageId,
        scope: spaceId,
        authentication: { caller: alice.caller, credential },
        resources: new ResourceContext(),
        access: {
            authorizer: new Authorizer([space, folder], []),
            database,
            environment: world,
            within: async () => [],
        },
    });
    const authorization = context.requireAuthorization();

    // resolve the space, its folder and the universe, its ancestor, and access the folder as the caller
    expect([
        await refusal(authorization.in(spaceId)),
        await refusal(authorization.in(folderId)),
        await refusal(authorization.in("universe")),
        context.access(folderId).subject,
    ]).toEqual(["done", "done", "done", alice.caller.subject]);
});

test("abort calls at the deadline", async () => {
    // start a call under a 1 s deadline
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const context = new RequestContext(new Request("https://fixture.test/"), {
        environment: world,
        audience: hosting.package.id,
        resources: new ResourceContext(),
        deadline: Deadline.after(1000, world.clock),
    });

    // pass the deadline
    await simulation.jump(world.clock.now() + 1000);

    // expect the call's signal to end with it, while its streams live on
    expect([Deadline.isPassed(context.signal), context.drain.aborted]).toEqual([true, false]);
});

test("go on with a call past its caller's lapse, and end a stream at it", async () => {
    // start a call by a credential that lapses in a minute
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const authentication = authenticateUser("alice", world.clock.now());
    const { credential } = authentication;
    const context = new RequestContext(new Request("https://fixture.test/"), {
        environment: world,
        audience: credential.audience,
        resources: new ResourceContext(),
        authentication,
        lapse: RequestContext.lapse(credential, world.clock, new AbortController().signal),
    });

    // pass the lapse
    await simulation.jump(credential.expiresAt);

    // expect the stream to end with it, and the call to go on as the same caller
    expect({
        stream: await refusal(Promise.reject(context.signal.reason)),
        call: context.drain.aborted,
        caller: context.access(credential.scope).subject.id,
    }).toEqual({
        stream: [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: the caller's credential lapsed",
        ],
        call: false,
        caller: "alice",
    });
});

/** Apply the same identity and object rules to direct and forwarded requests. */
test.each(["direct", "forwarded"])("host personal notes through %s requests", async (transport) => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // declare the note permissions
    const packageId = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const spaceId = schema.identifier("space").parse("space-019f7480-0000-7000-8000-000000000002");
    const module = { package: { id: packageId, name: "@example/notes", version: "2026.9.0" } };
    const note = new Policy(module.package, {
        name: "note",
        attributes: { public: "boolean" },
        relations: {
            owner: { subjects: [principal.user] },
            reader: { subjects: [principal.user], grantedBy: "manage" },
        },
        permissions: {
            read: union(relation("owner"), relation("reader"), resource({ public: true })),
            manage: relation("owner"),
        },
        reserved: ["manage"],
    });
    const key = schema.object({ id: schema.string() });
    const procedures = {
        me: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "identity",
            permission: { principals: [principal.user, principal.machine, principal.installation] },
            audit: "access",
        })
            .route({ method: "GET", path: "/me" })
            .output(schema.string()),
        read: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: note.permission("read"),
            audit: "access",
        })
            .route({ method: "GET", path: "/notes/{id}" })
            .input(key)
            .output(schema.string()),
        watch: Procedure.of({
            package: PackageVersion.of(fixturePackage),
            authentication: "public",
            permission: note.permission("read"),
            audit: "access",
        })
            .route({ method: "GET", path: "/notes/{id}/watch" })
            .input(key)
            .output(eventIterator(schema.string())),
    };

    // sign credentials with an asymmetric key
    const { pair } = await KeyPair.generate(world.crypto);
    const issuer = new TokenIssuer({
        issuer: "https://account.example",
        authority: { kind: "universe" },
        sign: (payload, header) =>
            Jwt.sign(
                payload,
                { ...header, alg: "ES256", kid: "current" },
                pair.privateKey,
                world.crypto,
            ),
    });
    const trust: TokenTrust = {
        authority: { kind: "universe" },
        keys: { keys: [{ ...pair.publicKey, kid: "current", alg: "ES256" }] },
    };
    const verifier = new TokenVerifier({
        issuers: async (name) => (name === "https://account.example" ? trust : undefined),
        environment: world,
    });
    const owner: Subject = principal.user.reference("universe", "owner");
    const guest: Subject = principal.user.reference("universe", "guest");
    const credentials = new Map<string, string>();
    for (const subject of [owner, guest]) {
        const now = world.clock.now();
        const token = await issuer.issue(
            {
                caller: Caller.of(subject),
                credential: {
                    kind: "session",
                    id: subject.id,
                    client: Identifier.create("client", world),
                    audience: packageId,
                    scope: spaceId,
                    verifiedAt: now,
                    expiresAt: now + 60000,
                },
            },
            world.clock.now(),
            world,
        );
        credentials.set(subject.id, token.accessToken);
    }

    // store notes and their relationships in a database
    const noteTable = defineTable("note", {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        owner: text("owner").notNull(),
        public: boolean("public").notNull(),
    });
    const space = new Policy(module.package, { name: "space", permissions: {}, scope: true });
    const authorizer = new Authorizer(
        [note, space],
        [
            {
                policy: note,
                table: noteTable,
                id: "id",
                scope: "scope",
                attributes: { public: "public" },
                relations: { owner: { column: "owner", scope: "universe" } },
            },
        ],
    );
    const storage = await TestDatabase.create(
        tablesOf({ packages: [], follows: [], tables: [noteTable] }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await new TestAccess(database, world).replicateScope(
        {
            packageId,
            type: "space",
            scope: "universe",
            id: spaceId,
        },
        space,
    );
    await database
        .insert(noteTable)
        .values(
            ["one", "two"]
                .map((id) => ({ id, scope: spaceId, owner: owner.id, public: false }))
                .map((each) => Table.completeRow(noteTable, Table.values(noteTable, each))),
        );
    const asOwner = AccessContext.of(Caller.of(owner), world.clock.now());

    // store the host's installation state, and hold the stream's second value until released
    const released = Promise.withResolvers<void>();
    let isEnabled = true;
    let invocations = 0;
    let authentications = 0;
    const outcomes: string[] = [];
    const resources = new ResourceContext();
    const implementation = implement(procedures).$context<RequestContext>();
    await using server = Server.start({
        environment: world,
        package: hosting.package,
        scopes: [spaceId],
        resources,
        authenticate: async (request) => {
            authentications++;

            return request.headers.has("authorization") || request.headers.has("cookie")
                ? verifier.authenticate(request, {
                      audience: packageId,
                      now: world.clock.now(),
                      partition: spaceId,
                  })
                : undefined;
        },
        authorizeMachine: async () => {
            if (!isEnabled) {
                throw CallError.http("FORBIDDEN", { message: "host procedures are disabled" });
            }
        },
        router: implementation.router({
            me: implementation.me.handler(({ context }) => Caller.sender(context.caller()).id),
            read: implementation.read.handler(({ context }) => {
                invocations++;
                expect(context.resources).toBe(resources);

                return "personal note";
            }),
            watch: implementation.watch.handler(async function* () {
                yield "first";
                await released.promise;
                yield "second";
            }),
        }),
        health: new Health("notes", world.telemetry),
        drainTimeout: 1000,
        audit: async (event) => {
            outcomes.push(event.outcome);
        },
        access: {
            authorizer,
            database,
            environment: world,
            within: async () => [],
            target: async ({ input }) => note.reference(spaceId, key.parse(input).id),
        },
    });

    // forward the original credential
    let bearer: string | undefined = credentials.get(owner.id);
    const client = createClient(
        { router: procedures },
        {
            url: "https://notes.example",
            headers: () =>
                bearer !== undefined && bearer !== "" ? { authorization: `Bearer ${bearer}` } : {},
            fetch: (request) =>
                server.fetch(
                    transport === "direct"
                        ? request
                        : new Request(request, {
                              headers: new Headers([...request.headers, ["Destack-User", "owner"]]),
                          }),
                ),
        },
        world,
    );
    expect(await client.me()).toBe("owner");
    expect(await client.read({ id: "one" })).toBe("personal note");
    expect(await client.read({ id: "one" })).toBe("personal note");
    expect(authentications).toBe(3);

    // limit an owner's token to one object by their stored grant to it
    const now = world.clock.now();
    const token = principal.client.reference(Scope.universe.id, "client-restricted");
    const granted = await new TestAccess(database, world).replicateGrant(owner, token, [
        { permission: note.permission("read"), scope: spaceId, objectId: "one" },
    ]);
    const restricted = await issuer.issue(
        {
            caller: {
                ...Caller.of(owner),
                actors: [token],
                grants: [granted.id],
                permissions: granted.permissions,
            },
            credential: {
                kind: "personal",
                id: "restricted-token",
                client: Identifier.create("client", world),
                audience: packageId,
                scope: spaceId,
                verifiedAt: now,
                expiresAt: now + 60000,
            },
        },
        world.clock.now(),
        world,
    );
    bearer = restricted.accessToken;
    expect(await client.read({ id: "one" })).toBe("personal note");
    expect(await refusal(client.read({ id: "two" }))).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: user 'universe/owner' cannot read note 'space-019f7480-0000-7000-8000-000000000002/two'",
    ]);

    // grant a collaborator one object
    bearer = credentials.get(guest.id);
    expect(await refusal(client.read({ id: "one" }))).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: user 'universe/guest' cannot read note 'space-019f7480-0000-7000-8000-000000000002/one'",
    ]);
    const byOwner = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(authorizer, database, () => asOwner, world, call);
    const shared = await byOwner((authorization) =>
        Relationship.grant(
            {
                object: note.reference(spaceId, "one"),
                relation: "reader",
                subject: guest,
            },
            authorization,
        ),
    );
    expect(await client.read({ id: "one" })).toBe("personal note");
    expect(await refusal(client.read({ id: "two" }))).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: user 'universe/guest' cannot read note 'space-019f7480-0000-7000-8000-000000000002/two'",
    ]);
    await byOwner((authorization) => Relationship.revoke(shared.object, shared.id, authorization));
    expect(await refusal(client.read({ id: "one" }))).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: user 'universe/guest' cannot read note 'space-019f7480-0000-7000-8000-000000000002/one'",
    ]);

    // allow public notes and reject invalid credentials
    await database.update(noteTable).set({ public: true }).where(eq(noteTable.id, "one"));
    bearer = undefined;
    expect(await client.read({ id: "one" })).toBe("personal note");
    expect(await refusal(client.me())).toEqual([
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: caller credential is missing",
    ]);
    bearer = "invalid";
    expect(await refusal(client.read({ id: "one" }))).toEqual([
        "UNAUTHORIZED",
        "TOKEN_UNAUTHENTICATED",
        "invalid access token",
    ]);

    // enforce suspension and recheck grants during streams
    bearer = undefined;
    isEnabled = false;
    expect(await refusal(client.read({ id: "one" }))).toEqual([
        "FORBIDDEN",
        "FORBIDDEN",
        "host procedures are disabled",
    ]);
    isEnabled = true;
    const stream = await client.watch({ id: "one" });
    expect(await stream.next()).toEqual({ done: false, value: "first" });
    await database.update(noteTable).set({ public: false }).where(eq(noteTable.id, "one"));
    released.resolve();
    expect(await refusal(stream.next())).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'note.read' is forbidden: anonymous 'universe/anonymous' cannot read note 'space-019f7480-0000-7000-8000-000000000002/one'",
    ]);
    expect(invocations).toBe(5);
    expect(outcomes).toEqual([
        "success",
        "success",
        "success",
        "success",
        "denied",
        "denied",
        "success",
        "denied",
        "denied",
        "success",
        "denied",
        "denied",
        "denied",
        "denied",
    ]);
});

test("read isReadOnly from ACCESS_HEADER and credential", () => {
    // build plain, header-confined, and credential-confined contexts
    const world = testSimulation().environment("test");
    const base = {
        audience: fixturePackage.id,
        resources: new ResourceContext(),
        environment: world,
    };
    const plain = new RequestContext(new Request("https://fixture.test"), base);
    const byHeader = new RequestContext(
        new Request("https://fixture.test", { headers: { [ACCESS_HEADER]: "read" } }),
        base,
    );
    const otherHeader = new RequestContext(
        new Request("https://fixture.test", { headers: { [ACCESS_HEADER]: "write" } }),
        base,
    );

    // build a context with a read-only credential
    const alice = authenticateUser("alice", world.clock.now());
    const byCredential = new RequestContext(new Request("https://fixture.test"), {
        ...base,
        authentication: { ...alice, credential: { ...alice.credential, access: "read" } },
    });

    expect([
        plain.isReadOnly,
        byHeader.isReadOnly,
        otherHeader.isReadOnly,
        byCredential.isReadOnly,
    ]).toEqual([false, true, false, true]);
});
