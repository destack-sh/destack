import {
    ReplicaSet,
    RequestId,
    Scope,
    Subject,
    replica,
    replicaKey,
    replicaSubscription,
    replicaScope,
    replicaTables,
} from "@destack/sync";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import {
    testSimulation,
    testIdentity,
    testEvents,
    serversOf,
    TestObjectStore,
} from "../src/test/index.ts";
import { users } from "./fixture/user.ts";
import {
    AccessContext,
    AccessError,
    Caller,
    none,
    principal,
    relation,
    union,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase, TABLE, Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { subjectContext, testCallKey } from "@destack/object/test";
import { RequestContext } from "@destack/object/server";
import { ResourceContext } from "@destack/resource/context";
import { Identifier, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    activity,
    defineObject,
    defineShape,
    field,
    grant,
    QUERIES_PUBLICATION,
    Shape,
} from "../src/index.ts";
import { implementPackage } from "../src/server/index.ts";
import { definePackage } from "@destack/object";
import { spaceId } from "./fixture/device.ts";
import { openSpace, space, spacePrincipal } from "../src/test/space.ts";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { tablesOf } from "../src/stack/db.ts";
import { TestRemote } from "../src/test/publisher.ts";
import { call } from "@orpc/server";
import type { ObjectRemote } from "../src/client/index.ts";
import type { Environment } from "@destack/environment";
import objectPackage from "../src/package.ts";
import { argument, plural, t } from "@destack/locale";

/** A mention of a person in a space, readable by that person wherever a replica has it. */
const mention = defineObject(
    {
        name: "mention",
        plural: "mentions",
        title: t`${plural(argument("count"), { one: "Mention", other: "Mentions" })}`,
        scope: space,
        fields: { recipient: field.subject(), text: field.string() },
        access: {
            relations: { recipient: { subjects: [principal.user] } },
            permissions: { read: relation("recipient"), post: none() },
        },
    },
    (method) => ({
        create: method.create("post", {
            fields: ["recipient", "text"],
        }),
    }),
);

/** People, whose home space follows their replicas on their behalf. */
const person = defineObject({
    name: "user",
    plural: "users",
    title: t`${plural(argument("count"), { one: "User", other: "Users" })}`,
    scope: "universe",
    fields: {},
    access: {
        represents: principal.user,
        relations: { home: { subjects: [principal.space] } },
        permissions: { follow: relation("home") },
    },
});

/** The mentions of a space a home follows for its person. */
const mentionShape = defineShape({
    name: "mentions",
    parameters: schema.object({}),
    objects: [mention],
    queries: () => [mention.query({})],
});

test("refuse a follow whose caller's credential lapsed before its first page, for the follower to resume anew", async () => {
    // serve a space's mentions on a simulated clock
    const simulation = testSimulation(Date.UTC(2026, 9, 1));
    const { clock } = simulation;
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // sign alice in, let her credential lapse, then follow the space's mentions as her
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const context = subjectContext(alice, spaceId, {
        signal: following.signal,
        environment: world,
    });
    await simulation.jump(clock.now() + TOKEN_LIFETIME_MILLISECONDS);
    await Promise.resolve();
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { mentions: mention.query() } },
            }),
            revision: FOLLOWER_REVISION,
        },
        context,
    );
    expect(await refusal(pages.next())).toEqual([
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: the caller's credential lapsed",
    ]);
});

test("list and follow the mentions a home has as replicas of another space, from the moment the replica appears", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a mention of alice in another space beside her home, both readable by anyone
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const other = Identifier.create("space", world);
    await openSpace(database, world, spaceId);
    await openSpace(database, world, other);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });
    const alice = principal.user.reference("universe", users.alice);
    const [created] = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(other)), world.clock.now()),
        {
            id: RequestId.create(world),
            calls: [
                mention.call("create", {
                    spaceId: other,
                    recipient: alice,
                    text: "@alice",
                }),
            ],
        },
    );
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);

    // follow the home's mentions as alice, then store the mention in a replica decided for her below the home, as a follow on her behalf writes it
    const listed = async () => {
        const { items } = schema
            .looseObject({ items: schema.array(schema.looseObject({ id: schema.string() })) })
            .parse(
                await store.query(
                    AccessContext.of(Caller.of(alice), world.clock.now()),
                    mention.call("list", { spaceId }),
                ),
            );

        return items.map((item) => item.id);
    };
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { mentions: mention.query() } },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { environment: world, signal: following.signal }),
    );
    const first = await pages.next();
    const before = await listed();
    const table = mention.table[TABLE].sqlName;
    await database.transaction(async (replicating) => {
        await replicating
            .insert(replica)
            .values(
                Table.completeRow(
                    replica,
                    Table.values(replica, { name: "mentions", scope: other, tables: [table] }),
                ),
            );
        await replicating.insert(replicaScope).values(
            Table.completeRow(
                replicaScope,
                Table.values(replicaScope, {
                    name: "mentions",
                    scope: other,
                    table,
                    living: other,
                }),
            ),
        );
        await replicating.insert(replicaSubscription).values(
            ReplicaSet.subscriptionColumns(
                { name: "mentions", scope: other },
                {
                    name: "mentions",
                    publication: QUERIES_PUBLICATION,
                    scope: other,
                    target: spaceId,
                    subject: alice,
                    parameters: {},
                },
                "caller",
            ),
        );
        await replicating.insert(replicaKey).values(
            Table.completeRow(
                replicaKey,
                Table.values(replicaKey, {
                    name: "mentions",
                    scope: other,
                    table,
                    key: JSON.stringify([table, id]),
                    concealed: [],
                }),
            ),
        );
    });

    // list the replicated mention in the home, and send it to the follower once the replica appears
    const inserted = async () => {
        for await (const page of pages) {
            const changes = page.changes.filter((change) => change.table === table);
            if (changes.length > 0) {
                return changes.map((change) => [
                    change.operation,
                    change.row["id"],
                    change.row["scope"],
                ]);
            }
        }

        return [];
    };
    expect([first.done, before, await listed(), await inserted()]).toEqual([
        false,
        [],
        [id],
        [["insert", id, other]],
    ]);
});

test("follow a person's mentions on their behalf as the home they relate, and refuse another space", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store mentions of alice and bob in a space, and relate alice's home as her home
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention, person }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const home = Identifier.create("space", world);
    const stranger = Identifier.create("space", world);
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, person]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });
    const aliceId = Identifier.create("user", world);
    const alice = principal.user.reference("universe", aliceId);
    const bob = principal.user.reference("universe", Identifier.create("user", world));
    await store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
        id: RequestId.create(world),
        calls: [alice, bob].map((recipient) =>
            mention.call("create", {
                spaceId,
                recipient: Subject.object(recipient),
                text: "@",
            }),
        ),
    });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: aliceId,
                        scope: "universe",
                        createdAt: 0,
                        updatedAt: 0,
                    }),
                ),
            ),
    );
    await new TestAccess(database, world).replicateRelationship(
        person.reference("universe", aliceId),
        "home",
        spacePrincipal(home),
    );

    // read the first page of alice's mentions as a space, for the readers below it
    const subscription = Shape.subscription(spaceId, [{ shape: mentionShape, keys: [{}] }], {
        target: home,
        subject: alice,
    });
    const first = async (context: RequestContext) => {
        const pages = store.source.relayed(
            { ...subscription, revision: FOLLOWER_REVISION },
            context,
        );
        const page = await pages.next();
        await pages.return(undefined);

        return page.done === true
            ? []
            : page.value.changes.map((change) => [change.operation, change.row["recipientId"]]);
    };
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const as = (principalOf: string) =>
        subjectContext(spacePrincipal(principalOf), spaceId, {
            environment: world,
            signal: following.signal,
        });

    // decide the home's page for alice alone, and refuse a space alice does not relate
    expect(await first(as(home))).toEqual([["insert", alice.id]]);
    await expect(first(as(stranger))).rejects.toThrow(
        AccessError.of(
            "PERMISSION_DENIED",
            `permission 'user.follow' is forbidden: space 'universe/${stranger}' cannot follow user 'universe/${alice.id}'`,
            {
                data: {
                    permission: "user.follow",
                    object: `user universe/${alice.id}`,
                    caller: `space universe/${stranger}`,
                },
            },
        ),
    );
});

test("allow a home's follow on its person's behalf with a token bound to the followed space, and refuse a token without the person's home set", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a mention of alice in a space, and her user row without any relationship
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention, person }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, person]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });
    const aliceId = Identifier.create("user", world);
    const alice = principal.user.reference("universe", aliceId);
    await store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
        id: RequestId.create(world),
        calls: [
            mention.call("create", {
                spaceId,
                recipient: alice,
                text: "@",
            }),
        ],
    });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: aliceId,
                        scope: "universe",
                        createdAt: 0,
                        updatedAt: 0,
                    }),
                ),
            ),
    );

    // follow alice's mentions as her home with a token bound to the followed space, stating its sets
    const home = spacePrincipal(Identifier.create("space", world));
    const subscription = Shape.subscription(spaceId, [{ shape: mentionShape, keys: [{}] }], {
        target: home.id,
        subject: alice,
    });
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const bound = (sets: readonly Subject[]) => {
        const now = world.clock.now();
        const request = new Request("https://test.local", { signal: following.signal });

        return new RequestContext(request, {
            audience: mention.package.id,
            scope: spaceId,
            authentication: {
                caller: { ...Caller.of(home), groups: sets },
                credential: {
                    kind: "space-key",
                    id: home.id,
                    audience: mention.package.id,
                    scope: spaceId,
                    verifiedAt: now,
                    expiresAt: now + 60_000,
                },
            },
            resources: new ResourceContext(),
            environment: world,
        });
    };
    const first = async (context: RequestContext) => {
        const pages = store.source.relayed(
            { ...subscription, revision: FOLLOWER_REVISION },
            context,
        );
        const page = await pages.next();
        await pages.return(undefined);

        return page.done === true
            ? []
            : page.value.changes.map((change) => [change.operation, change.row["recipientId"]]);
    };

    // allow the token stating her home set, and refuse one without it
    expect([
        await first(bound([{ ...alice, relation: "home" }])),
        await refusal(first(bound([]))),
    ]).toEqual([
        [["insert", alice.id]],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'user.follow' is forbidden: space 'universe/${home.id}' cannot follow user 'universe/${aliceId}'`,
        ],
    ]);
});

test("refuse an anonymous follower of a subject's shape as unauthenticated, and another subject as forbidden", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve a space's mentions and the people a home follows them for
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention, person }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, person]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow alice's mentions without a credential, then as a space she does not relate
    const alice = principal.user.reference("universe", Identifier.create("user", world));
    const subscription = Shape.subscription(spaceId, [{ shape: mentionShape, keys: [{}] }], {
        target: spaceId,
        subject: alice,
    });
    const first = (context: RequestContext) =>
        store.source.relayed({ ...subscription, revision: FOLLOWER_REVISION }, context).next();
    const anonymous = new RequestContext(new Request("https://test.local"), {
        audience: mention.package.id,
        scope: spaceId,
        resources: new ResourceContext(),
        environment: world,
    });
    const strangerId = Identifier.create("space", world);
    const stranger = subjectContext(spacePrincipal(strangerId), spaceId, {
        environment: world,
    });

    // ask the anonymous follower to authenticate, and deny the authenticated stranger
    expect([await refusal(first(anonymous)), await refusal(first(stranger))]).toEqual([
        [
            "UNAUTHORIZED",
            "CREDENTIAL_UNAUTHENTICATED",
            "authentication required: caller credential is missing",
        ],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'user.follow' is forbidden: space 'universe/${strangerId}' cannot follow user 'universe/${alice.id}'`,
        ],
    ]);
});

test("refuse a follow with malformed chain parameters as a bad request", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve a space's mentions
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the space's chain as the space itself with parameters listing no scopes
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relayed(
        {
            name: `chain:${spaceId}`,
            publication: store.source.chainPublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: { local: [] },
            revision: FOLLOWER_REVISION,
        },
        subjectContext(spacePrincipal(spaceId), spaceId, {
            environment: world,
            signal: following.signal,
        }),
    );

    // refuse the parameters as the follower's bad input, listing the missing fields
    expect(await refusal(pages.next())).toEqual([
        "BAD_REQUEST",
        "PARAMETERS_INVALID",
        "publication 'chain' is invalid: its parameters do not match: 'scopes: invalid input: expected array, received undefined; replicated: invalid input: expected array, received undefined; via: invalid input: expected array, received undefined; between: invalid input: expected array, received undefined'",
    ]);
});

test("end a stream that left out an unserved type once the store serves it", async () => {
    // store a space's mentions and memos, serving the mentions alone
    const simulation = testSimulation(Date.UTC(2026, 9, 1));
    const { clock } = simulation;
    const world = simulation.environment("test");
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "Memo", other: "Memos" })}`,
            scope: space,
            fields: { text: field.string() },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({ create: method.create("write", { fields: ["text"] }) }),
    );
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention, memo }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the space's memos as alice, which the store answers with none
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relayed(
        {
            name: QUERIES_PUBLICATION,
            publication: store.source.queriesPublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: schema.jsonObject().parse({ queries: { memos: memo.query({}) } }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
    );
    const first = await pages.next();

    // serve the memos, then read the stream to its end
    store.apply(serversOf([mention, memo]), []);
    await simulation.jump(clock.now() + 60_000);
    const rest = await Array.fromAsync(pages);

    // end the stream at once, for its follower to resume and compile the memos
    expect([first.done === false && first.value.complete, rest]).toEqual([true, []]);
});

test("answer a replicated type's query over its replica rows, and refuse its mutations", async () => {
    // store a realm's row as a replica of a home it has no route to
    const world = testSimulation().environment("test");
    const { store, realm, realmId, owner } = await openRealms(world);

    // answer the realm's query as its owner, and refuse renaming it, which its home does
    const caller = subjectContext(owner, realmId, { environment: world }).access();
    expect({
        described: await store.query(caller, realm.call("describe", { id: realmId })),
        renamed: await refusal(
            store.mutate(caller, {
                id: RequestId.create(world),
                calls: [realm.call("rename", { id: realmId, title: "Globe" })],
            }),
        ),
    }).toEqual({
        described: { title: "Atlas" },
        renamed: [
            "PRECONDITION_FAILED",
            "REPLICA_BLOCKED",
            "cannot change 'realm' rows: they are replicas here, so send changes to their home",
        ],
    });
});

test("send a change of a replicated type's row to its home, which decides it", async () => {
    // store a realm's row as a replica of a home it reaches, which records the pushes and refuses them
    const world = testSimulation().environment("test");
    const pushed: unknown[] = [];
    const refused = {
        code: "FORBIDDEN" as const,
        reason: "PERMISSION_DENIED",
        domain: "@destack/access",
        message:
            "permission 'node.write' is forbidden: user 'universe/user-1' cannot write node 'space-1/node-1'",
    };
    const silent = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) };
    const home = TestRemote.of(
        { stream: () => silent, request: async () => {} },
        {
            push: async (scope, push) => {
                const methods = push.mutations.flatMap((mutation) =>
                    mutation.calls.map((entry) => entry.method),
                );
                pushed.push([scope, methods]);
                const outcomes = push.mutations.map((mutation) => ({
                    id: mutation.id,
                    outcome: { error: refused },
                }));
                const watermark = {
                    scope,
                    log: "home",
                    epoch: "01996ab0-0000-7000-8000-000000000001",
                    sequence: 1,
                };

                return { outcomes, queued: [], watermark };
            },
        },
    );
    const { store, realm, realmId, owner } = await openRealms(world, home);

    // rename the realm as its owner
    const caller = subjectContext(owner, realmId, { environment: world }).access();
    const renamed = await refusal(
        store.mutate(caller, {
            id: RequestId.create(world),
            calls: [realm.call("rename", { id: realmId, title: "Globe" })],
        }),
    );

    // send the rename to the realm's home, answering its refusal
    expect([pushed, renamed]).toEqual([
        [[Scope.universe.id, ["rename"]]],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.write' is forbidden: user 'universe/user-1' cannot write node 'space-1/node-1'",
        ],
    ]);
});

test("list and replicate only the rows a query's permission allows, drop a row once the follower loses it, and refuse an undeclared permission", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store two loans alice reads, the first one hers to use
    const loan = defineObject(
        {
            name: "loan",
            plural: "loans",
            title: t`${plural(argument("count"), { one: "Loan", other: "Loans" })}`,
            scope: space,
            fields: { reader: field.subject(), consumer: field.subject(), title: field.string() },
            access: {
                relations: {
                    reader: { subjects: [principal.user] },
                    consumer: { subjects: [principal.user] },
                },
                permissions: {
                    read: union(relation("reader"), relation("consumer")),
                    use: relation("consumer"),
                    post: none(),
                },
            },
        },
        (method) => ({
            create: method.create("post", {
                fields: ["reader", "consumer", "title"],
            }),
            update: method.update("post", {
                fields: ["consumer"],
            }),
        }),
    );
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { loan }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([loan]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: loan.package },
    });
    const alice = principal.user.reference("universe", users.alice);
    const bob = principal.user.reference("universe", users.bob);
    const self = AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now());
    const create = async (title: string, consumer: Subject) => {
        const [created] = await store.mutate(self, {
            id: RequestId.create(world),
            calls: [
                loan.call("create", {
                    spaceId,
                    reader: Subject.object(alice),
                    consumer: Subject.object(consumer),
                    title,
                }),
            ],
        });

        return schema
            .looseObject({ id: schema.string(), revision: schema.number() })
            .parse(created);
    };
    const lent = await create("Lent", alice);
    const read = await create("Read", bob);

    // list the loans alice reads, and those she may also use
    const list = async (permission?: "use") => {
        const listed = await store.query(
            subjectContext(alice, spaceId, { environment: world }).access(),
            loan.call("list", { spaceId, ...(permission === undefined ? {} : { permission }) }),
        );

        return listed.items.map((item) => item.id).toSorted();
    };
    const listed = { read: await list(), used: await list("use") };

    // follow the loans alice may use, as alice
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: "loans",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { loans: loan.query({ permission: "use" }) } },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { environment: world, signal: following.signal }),
    );
    const table = loan.table[TABLE].sqlName;
    const titles = async () => {
        // read the open stream's pages until one changes the loans
        for (;;) {
            const next = await pages.next();
            const changes = next.done === true ? [] : next.value.changes;
            const loans = changes.filter((change) => change.table === table);
            if (next.done === true || loans.length > 0) {
                return loans.map((change) => [change.operation, change.row["id"]]);
            }
        }
    };
    const first = await titles();

    // let bob use the first loan instead, which alice still reads
    await store.mutate(self, {
        id: RequestId.create(world),
        calls: [
            loan.call("update", {
                spaceId,
                id: lent.id,
                revision: lent.revision,
                consumer: Subject.object(bob),
            }),
        ],
    });
    const second = await titles();

    // list and replicate the loan alice may use alone, drop it once she may no longer use it, and refuse an undeclared permission
    const undeclared = await refusal(
        store.source
            .relayed(
                {
                    ...store.source.queriesPublication.subscription({
                        name: "loans",
                        scope: spaceId,
                        target: spaceId,
                        parameters: {
                            queries: {
                                loans: {
                                    object: "loan",
                                    package: loan.package.id,
                                    permission: "lend",
                                },
                            },
                        },
                    }),
                    revision: FOLLOWER_REVISION,
                },
                subjectContext(alice, spaceId, { environment: world, signal: following.signal }),
            )
            .next(),
    );
    expect([listed, first, second, undeclared]).toEqual([
        { read: [lent.id, read.id].toSorted(), used: [lent.id] },
        [["insert", lent.id]],
        [["delete", lent.id]],
        [
            "BAD_REQUEST",
            "PERMISSION_INVALID",
            "permission 'lend' is invalid: object loan has no such permission",
        ],
    ]);
});

test("answer a follow of a type the scope does not install with a complete page of no rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve mentions alone in the space
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow a type of a package the space does not install, as alice
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const alice = principal.user.reference("universe", users.alice);
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: "activity",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { activity: activity.query() } },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { environment: world, signal: following.signal }),
    );
    const first = await pages.next();

    // answer the follow as complete and empty, and leave it open for when the type arrives
    expect(
        first.done === true ? "ended" : [first.value.complete, first.value.changes.length],
    ).toEqual([true, 0]);
});

test("answer a query follow of a type the store does not serve with a complete page of no rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // open a space serving mentions alone
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the grants in the space as the space
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relayed(
        {
            ...store.source.queriesPublication.subscription({
                name: spaceId,
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { grants: grant.query({ scopes: "every" }) } },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(spacePrincipal(spaceId), spaceId, {
            environment: world,
            signal: following.signal,
        }),
    );
    const first = await pages.next();

    // answer it as complete and empty, as the store serves no grant type
    expect(
        first.done === true ? "ended" : [first.value.complete, first.value.changes.length],
    ).toEqual([true, 0]);
});

test("forward a stranger's push of a replicated row to its home, which decides it as the stranger", async () => {
    // store a realm's row as a replica of a home it reaches, the home refusing every push
    const world = testSimulation().environment("test");
    const pushed: unknown[] = [];
    const refused = {
        code: "FORBIDDEN" as const,
        reason: "PERMISSION_DENIED",
        domain: "@destack/access",
        message:
            "permission 'node.write' is forbidden: user 'universe/user-1' cannot write node 'space-1/node-1'",
    };
    const silent = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) };
    const home = TestRemote.of(
        { stream: () => silent, request: async () => {} },
        {
            push: async (scope, push) => {
                pushed.push([scope, push.mutations.length]);
                const outcomes = push.mutations.map((mutation) => ({
                    id: mutation.id,
                    outcome: { error: refused },
                }));
                const watermark = {
                    scope,
                    log: "home",
                    epoch: "01996ab0-0000-7000-8000-000000000001",
                    sequence: 1,
                };

                return { outcomes, queued: [], watermark };
            },
        },
    );
    const { store, realm, realmId } = await openRealms(world, home);

    // push a rename of the realm as a stranger to its scope
    const stranger = principal.user.reference(Scope.universe.id, users.other);
    const id = RequestId.create(world);
    const answered = await call(
        store.procedures().push,
        {
            scope: Scope.universe.id,
            mutations: [{ id, calls: [realm.call("rename", { id: realmId, title: "Globe" })] }],
        },
        { context: subjectContext(stranger, Scope.universe.id, { environment: world }) },
    );

    // send it to the home, which refuses it, without this store deciding it
    expect([answered.queued, answered.outcomes, pushed]).toEqual([
        [],
        [{ id, outcome: { error: refused } }],
        [[Scope.universe.id, 1]],
    ]);
});

test("refuse a push of a caller reading alone before forwarding it to the row's home", async () => {
    // store a realm's row as a replica of a home that records each push
    const world = testSimulation().environment("test");
    const pushed: unknown[] = [];
    const silent = { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) };
    const home = TestRemote.of(
        { stream: () => silent, request: async () => {} },
        {
            push: async (scope, push) => {
                pushed.push([scope, push.mutations.length]);
                throw new Error("the home receives no push of a caller reading alone");
            },
        },
    );
    const { store, realm, realmId } = await openRealms(world, home);

    // push a rename of the realm as a person whose credential reads alone
    const reader = principal.user.reference(Scope.universe.id, users.other);
    const id = RequestId.create(world);
    const answered = await refusal(
        call(
            store.procedures().push,
            {
                scope: Scope.universe.id,
                mutations: [{ id, calls: [realm.call("rename", { id: realmId, title: "Globe" })] }],
            },
            {
                context: subjectContext(reader, Scope.universe.id, {
                    environment: world,
                    access: "read",
                }),
            },
        ),
    );

    // refuse it at this store, sending nothing to the home
    expect([answered, pushed]).toEqual([
        [
            "FORBIDDEN",
            "WRITE_DENIED",
            `write to scope '${Scope.universe.id}' is forbidden: the caller's credential reads alone`,
        ],
        [],
    ]);
});

/** Store a realm's row as a replica of its home, reached through a remote when given. */
async function openRealms(world: Environment, remote?: ObjectRemote) {
    // store a realm's row as a replica of its home, enclosing the notes the store serves
    const realm = defineObject(
        {
            name: "realm",
            plural: "realms",
            title: t`${plural(argument("count"), { one: "Realm", other: "Realms" })}`,
            scope: "universe",
            fields: { title: field.string() },
            container: "partition",
            access: {
                permissions: { read: none(), write: none() },
            },
        },
        (method) => ({
            rename: method.update("write", { fields: ["title"] }),
            update: false,
            /** Read the realm's title. */
            describe: method.query({
                title: t`Describe`,
                permission: "read",
                output: schema.object({ title: schema.string() }),
            }),
        }),
    ).implement({
        methods: { describe: async (described) => ({ title: described.target.title }) },
    });
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
            scope: realm,
            fields: { text: field.string() },
            access: {
                permissions: { read: none(), write: none() },
            },
        },
        (method) => ({ create: method.create("write") }),
    );
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { note }, tables: [] }],
                // replicate the realms, which their home serves
                follows: [
                    defineShape({
                        name: "realms",
                        parameters: schema.object({}),
                        objects: [realm],
                        queries: () => [realm.query({})],
                    }).at(),
                ],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    const realmId = Identifier.create("realm", world);
    const owner = principal.user.reference(Scope.universe.id, users.owner);
    const access = new TestAccess(database, world);
    await access.replicateScope(realm.reference(Scope.universe.id, realmId), realm.policy);
    await access.replicateOwner(realm.reference(Scope.universe.id, realmId), owner);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(realm.table).values(
                Table.completeRow(
                    realm.table,
                    Table.values(realm.table, {
                        id: realmId,
                        scope: Scope.universe.id,
                        title: "Atlas",
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );

    // serve the notes, which make the enclosing realm known
    const store = TestObjectStore.of({
        servers: [
            implementPackage(
                definePackage({
                    ...testIdentity,
                    objects: [note],
                }),
                {},
            ),
        ],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(realmId),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: note.package },
        ...(remote === undefined ? {} : { remote }),
    });

    return { store, realm, realmId, owner };
}
