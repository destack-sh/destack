import { EVERY_SCOPE } from "../method/kind.ts";
import { type Environment, waitAborted, abortable, TaskGroup } from "@destack/environment";
import { worldTelemetry } from "../test/world.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import {
    testSimulation,
    testIdentity,
    FeedPublisher,
    followReplicas,
    testEvents,
    testServerContext,
    serversOf,
    testBlobs,
} from "../test/index.ts";
import { defineDatabase, eq, Key, TABLE, BLOB_TABLES, lease, lock, Table } from "@destack/db";
import { ControlLoop, type DatabaseConnection, ReadSet } from "@destack/db/database";
import { subjectContext, testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { definePackage, CallError } from "@destack/object";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import {
    AccessContext,
    accessGrant,
    Caller,
    contained,
    none,
    principal,
    relation,
    through,
    union,
    accessTables,
    accessRelationship,
    Relationship,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { canonicalize, Identifier, nth, present, schema, Uuid } from "@destack/schema";
import { shapeFollower, STORE_FOLLOWER } from "./follower.ts";
import {
    RequestId,
    Scope,
    type Page,
    ReplicaSet,
    type Subscription,
    SyncError,
} from "@destack/sync";
import { Feed } from "@destack/sync/dataflow";
import * as sync from "@destack/sync";
import {
    defineObject,
    Shape,
    field,
    DURABLE_PUBLICATION,
    type ObjectType,
    tablesOf,
    shareable,
} from "../index.ts";
import { ObjectSink, ObjectStore, defineServer } from "../server/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { spacePrincipal, openSpace, space } from "../test/space.ts";
import objectPackage from "../package.ts";
import { replicaRequest } from "./request.ts";
import { argument, plural, t } from "@destack/locale";
import { TestRemote } from "../test/publisher.ts";
import { PackageVersion } from "@destack/package";
import { request } from "../../tests/fixture/request.ts";
import type { ObjectRemote } from "./remote.ts";
import { testInstalled, testLocal } from "../test/server.ts";
import type { ServerContext } from "../workload/workload.ts";

/** The lag access allows a replica: 30 s. */
const LAG_MILLISECONDS = 30_000;

/** The source rows the incremental listing test follows: a thousand. */
const STRESS_ROWS = 1000;

/** How long a replica may take to arrive at its home or relist: 5 s, far above its milliseconds. */
const REPLICA_MILLISECONDS = 5000;

/** The feed's default heartbeat in milliseconds, which a waiting follower does not wait for. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** The account with the space. */
const accountId = schema
    .identifier("account")
    .parse("account-01996ab0-0000-7000-8000-000000000001");

/** The empty space the documents go into. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

/** Another space of the account outside every restriction here. */
const otherSpaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000003");

/** The space of an installation replicating the spaces' chains. */
const followingSpaceId = "space-01996ab0-0000-7000-8000-000000000005";

/** The installation replicating the spaces' chains, living in its space. */
const followingId = "installation-01996ab0-0000-7000-8000-000000000006";

/** Another account, without the spaces. */
const otherAccountId = schema
    .identifier("account")
    .parse("account-01996ab0-0000-7000-8000-000000000006");

/** The local types of a chain subscription's parameters. */
const LOCAL = schema.object({ local: schema.array(sync.ObjectTypeReference) }).loose();

/** Accounts with members that roles bind to, and installations reading them. */
const account = defineObject({
    name: "account",
    plural: "accounts",
    title: t`${plural(argument("count"), { one: "account", other: "accounts" })}`,
    scope: "universe",
    fields: {},
    container: "scope",
    access: {
        relations: {
            member: { subjects: [principal.user] },
            reader: { subjects: [principal.installation], grantedBy: null },
        },
        permissions: { read: union(relation("member"), relation("reader")) },
    },
});

/** Spaces within accounts, which installations read and replicate as granted. */
const accountSpace = defineObject({
    name: "space",
    plural: "spaces",
    title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
    scope: account,
    fields: {},
    container: "partition",
    access: {
        relations: {
            reader: { subjects: [principal.installation], grantedBy: null },
            replicator: { subjects: [principal.installation], grantedBy: null },
        },
        permissions: { read: relation("reader"), replicate: relation("replicator") },
    },
});

/** Remarks an installation stores in the spaces it follows. */
const remark = defineObject({
    name: "remark",
    plural: "remarks",
    title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
    scope: accountSpace,
    fields: { body: field.string() },
    access: {
        permissions: { read: none() },
    },
});

/** Annotations an installation stores in its space, each readable through its account. */
const annotation = defineObject({
    name: "annotation",
    plural: "annotations",
    title: t`${plural(argument("count"), { one: "annotation", other: "annotations" })}`,
    scope: accountSpace,
    fields: { account: field.reference(account).relate("account"), body: field.string() },
    access: {
        permissions: { read: through("account", "read") },
    },
});

/** Documents that only roles grant. */
const document = defineObject(
    {
        name: "document",
        plural: "documents",
        title: t`${plural(argument("count"), { one: "document", other: "documents" })}`,
        scope: accountSpace,
        fields: { title: field.string(schema.string().min(1)) },
        access: {
            permissions: { read: none(), write: none() },
        },
    },
    (method) => ({
        create: method.create(),
    }),
);

/** The accounts at the universe. */
const ACCOUNTS_SHAPE = {
    scope: Scope.universe.id,
    queries: [account.query({})],
};

/** The spaces and their documents at the universe. */
const DOCUMENTS_SHAPE = {
    scope: Scope.universe.id,
    queries: [accountSpace.query({ scope: EVERY_SCOPE }), document.query({ scope: EVERY_SCOPE })],
};

test("decide over relayed access", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const installed = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });

    // insert an account of alice, a member role carol has through the account, and its empty space at home
    const alice = principal.user.reference("universe", users.alice);
    const carol = principal.user.reference("universe", users.carol);
    const accountObject = account.reference(Scope.universe.id, accountId);
    const access = new TestAccess(home.database, world);
    await access.replicateScope(accountObject, account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await access.replicateOwner(accountObject, alice);
    await access.replicateRole(
        accountObject,
        {
            name: "member",
            description: "Writes documents in the account's spaces",
            permissions: [
                accountSpace.permission("read"),
                document.permission("read"),
                document.permission("write"),
            ],
        },
        { ...accountObject, relation: "member" },
    );
    await home.database.transaction(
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
                            object: accountObject,
                            relation: "member",
                            subject: carol,
                            createdAt: 0,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );

    // serve the documents of one space over the installation's database to each call's user, replicating its chain from the home database
    const feed = new Feed(home.database, accessTables);
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document]),
        remote: TestRemote.of(
            FeedPublisher.of(
                feed,
                (subscription) => store.source.buildReplica(subscription).queries,
            ),
        ),
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: {
            package: document.package,
        },
    });

    // follow the space's chain in one replica, which at the universe has the grants delegated in
    const head = await home.database.log.position();
    const { keys, tasks } = await followReplicas(store, {});
    onTestFinished(() => tasks.close());
    for (const scope of [spaceId, accountId, Scope.universe.id]) {
        await new ReplicaSet(installed.database).wait(scope, head, tasks.signal);
    }
    expect(keys.map(readScope)).toEqual([spaceId]);

    // create through tokens whose grants give the space, another one or everything, and list as alice
    const create = async (user: Identifier<"user">, title: string, restricted?: string) => {
        // limit the caller's token to one scope by its grant when asked
        const token = principal.client.reference(Scope.universe.id, `client-${user}`);
        const granted =
            restricted === undefined
                ? undefined
                : await new TestAccess(installed.database, world).replicateGrant(
                      principal.user.reference("universe", user),
                      token,
                      [document.permission("read"), document.permission("write")].map(
                          (permission) => ({ permission, scope: restricted }),
                      ),
                  );
        const context = userContext(
            user,
            spaceId,
            granted === undefined
                ? { environment: world }
                : {
                      environment: world,
                      actors: [token],
                      grants: [granted],
                  },
        );

        const created = store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [document.call("create", { spaceId: spaceId, title })],
            })
            .then(([written]) => written);
        const refused = await refusal(created);

        return refused === "done" ? (await created).title : refused;
    };
    const outcomes = [
        await create(users.alice, "Plan", spaceId),
        await create(users.alice, "Elsewhere", otherSpaceId),
        await create(users.dave, "Leak", spaceId),
        await create(users.dave, "Leak"),
        await create(users.carol, "Budget"),
    ];
    const listed = await store.query(
        userContext(users.alice, spaceId, { environment: world }).access(),
        document.call("list", { spaceId: spaceId }),
    );

    // allow the owner through a credential for the empty space and hide the space from the rest
    const hidden = ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${spaceId}' not found`];
    expect(outcomes).toEqual(["Plan", hidden, hidden, hidden, "Budget"]);
    expect(listed.items.map((item) => item.title).toSorted()).toEqual(["Budget", "Plan"]);
});

/** An account outside every chain the tests' followers have. */
const FOREIGN_ACCOUNT = "account-01996ab0-0000-7000-8000-0000000000ff";

test("record replica listing reads", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow another space's annotations for each document titled to ask for them
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document, annotation }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => machine.close());
    const store = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [annotation],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    where: () => ({ title: "Follow" }),
                    shape: async () => ({ scope: otherSpaceId, queries: [annotation.query()] }),
                }),
            ],
        }),
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });
    const id = Identifier.create("document", world);
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id,
                scope: spaceId,
                title: "Follow",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const subscriber = present(store.subscriber, "the store's subscriber");
    const reads = new ReadSet();
    await subscriber.subscriptions(machine.database.snapshot().recording(reads));

    // add a document the follow leaves out, then retitle the followed one out of the follow
    const after = (await machine.database.log.position()).sequence;
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: Identifier.create("document", world),
                scope: spaceId,
                title: "Draft",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    await machine.database.transaction(
        async (transaction) =>
            await transaction
                .update(document.table)
                .set({ title: "Other" })
                .where(eq(document.table.id, id)),
    );
    const changes = (await machine.database.log.read({ tables: [document.table], after })).changes;

    // touch the listing with the retitle alone
    expect(changes.map((change) => [change.operation, reads.touches(change)])).toEqual([
        ["insert", false],
        ["update", true],
    ]);
});

test("reread only touched keys", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow another space's annotations for each document, counting the key reads
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document, annotation }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => machine.close());
    let keyReads = 0;
    const store = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [annotation],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    shape: async (row, _parameters, view) => {
                        // read the row's peers too, so a peer's change touches the row's key
                        keyReads += 1;
                        await view
                            .read(document.table)
                            .findMany({ where: { title: `peer of ${row.id}` } });

                        return { scope: otherSpaceId, queries: [annotation.query()] };
                    },
                }),
            ],
        }),
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });
    const ids = Array.from({ length: STRESS_ROWS }, () => Identifier.create("document", world));
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values(
                ids
                    .map((id) => ({
                        id,
                        scope: spaceId,
                        title: "Notes",
                        createdAt: 1,
                        updatedAt: 1,
                    }))
                    .map((each) =>
                        Table.completeRow(document.table, Table.values(document.table, each)),
                    ),
            ),
    );
    const subscriber = present(store.subscriber, "the store's subscriber");

    // list every row's key, then list again for a retitled row and for an added one
    await subscriber.subscriptions(machine.database.snapshot());
    const listed = keyReads;
    const relist = async (change: () => PromiseLike<unknown>) => {
        const after = (await machine.database.log.position()).sequence;
        await change();
        const { changes } = await machine.database.log.read({ tables: [document.table], after });
        const before = keyReads;
        await subscriber.subscriptions(
            machine.database.snapshot().recording(new ReadSet()),
            changes,
        );

        return keyReads - before;
    };
    const retitled = await relist(() =>
        machine.database.transaction(
            async (transaction) =>
                await transaction
                    .update(document.table)
                    .set({ title: "Plans" })
                    .where(eq(document.table.id, nth(ids, 0))),
        ),
    );
    const added = await relist(() =>
        machine.database.transaction(
            async (transaction) =>
                await transaction.insert(document.table).values({
                    id: Identifier.create("document", world),
                    scope: spaceId,
                    title: "Added",
                    createdAt: 1,
                    updatedAt: 1,
                }),
        ),
    );
    const peered = await relist(() =>
        machine.database.transaction(
            async (transaction) =>
                await transaction.insert(document.table).values({
                    id: Identifier.create("document", world),
                    scope: spaceId,
                    title: `peer of ${nth(ids, 1)}`,
                    createdAt: 1,
                    updatedAt: 1,
                }),
        ),
    );

    // read each row's key once, then the retitled, the added, and the peered row's with its peer's
    expect({ listed, retitled, added, peered }).toEqual({
        listed: STRESS_ROWS,
        retitled: 1,
        added: 1,
        peered: 2,
    });
});

test("watch the tables row shapes read", async () => {
    // follow another space's annotations for each document, reading annotations to decide
    const world = testSimulation().environment("test");
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document, annotation }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => machine.close());
    const store = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [annotation],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    reads: [annotation.table],
                    shape: async () => ({ scope: otherSpaceId, queries: [annotation.query()] }),
                }),
            ],
        }),
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });

    // relist on the documents' changes and on the annotations' the shape reads
    expect(
        [document.table, annotation.table].map((table) => store.watched.includes(table)),
    ).toEqual([true, true]);
});

test("serve before follows are listed", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow nothing for any document, with no chain above the store
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => machine.close());
    const store = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [annotation],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    shape: async () => undefined,
                }),
            ],
        }),
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });

    // list the replicas for readiness itself, finding none to wait for
    const ready = present(store.packages[0]?.ready, "the package's readiness");
    const waited = world.clock.timeout(1000);
    await ready(waited);

    // become ready before the wait runs out, following nothing
    expect({ isTimedOut: waited.aborted, followed: await store.sink.followed() }).toEqual({
        isTimedOut: false,
        followed: [],
    });
});

test("skip follows at home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store two documents in a home, one asking for annotations at the home itself and one at another space
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => machine.close());
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values(
                ["own", "other"]
                    .map((title) => ({
                        id: Identifier.create("document", world),
                        scope: spaceId,
                        title,
                        createdAt: 1,
                        updatedAt: 1,
                    }))
                    .map((each) =>
                        Table.completeRow(document.table, Table.values(document.table, each)),
                    ),
            ),
    );
    const store = await ObjectStore.memory(accountSpace.reference(accountId, spaceId), {
        chain: async () => ({ kind: "home", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [annotation],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    shape: async (row) => ({
                        scope: row.title === "own" ? spaceId : otherSpaceId,
                        queries: [annotation.query()],
                    }),
                }),
            ],
        }),
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });

    // list the replicas in the store's sync loop, following its chain above it and the other space alone
    const tasks = new TaskGroup();
    tasks.run((signal) => new ControlLoop(machine.database, [store.syncing()]).run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    const scopes = async () =>
        (await store.sink.followed()).map((entry) => entry.subscription.scope);
    await expect.poll(scopes).toEqual([accountId, otherSpaceId]);
});

/** Follow another space's documents from a home, while a document of a machine asks for them. */
async function followNotes(world: Environment) {
    // store an account and its two spaces at home, and a document of the first space on a machine
    const home = await TestDatabase.create(
        tablesOf({ packages: [{ objects: { document }, tables: [] }], follows: [], tables: [] })
            .tables,
        { environment: world, isMigrated: true },
    );
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), machine.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await access.replicateScope(
        accountSpace.reference(accountId, otherSpaceId),
        accountSpace.policy,
    );
    const requesting = Identifier.create("document", world);
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: requesting,
                scope: spaceId,
                title: "Notes",
                createdAt: 1,
                updatedAt: 1,
            }),
    );

    // follow the other space's documents beside the scope chain while a document asks, failing refused streams
    const feed = new Feed(home.database, [...accessTables, ...document.tables]);
    const refusals = new Map<string, AbortController>();
    const closing = (scope: string) => {
        const refused = refusals.get(scope) ?? new AbortController();
        refusals.set(scope, refused);

        return refused;
    };
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [document],
            shapes: [
                Shape.per(document, {
                    parameters: async () => undefined,
                    shape: async (row) =>
                        row.title === "Notes"
                            ? { scope: otherSpaceId, queries: [document.query()] }
                            : undefined,
                }),
            ],
        }),
        publisher: (scope) => {
            // publish the feed, ending each stream once its scope's publisher closes
            const published = FeedPublisher.of(
                feed,
                (subscription) => store.source.buildReplica(subscription).queries,
            );

            return {
                request: published.request,
                stream: async function* (subscription, signal) {
                    const { signal: closed } = closing(scope);
                    yield* published.stream(subscription, AbortSignal.any([signal, closed]));
                    closed.throwIfAborted();
                },
            };
        },
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });

    // follow the replicas to the home's head
    const controller = new AbortController();
    const loop = new ControlLoop(machine.database, [store.syncing()]);
    const telemetry = worldTelemetry(store.environment);
    const failures: string[] = [];
    const take = () => failures.push(...telemetry.take().map((exception) => exception.message));
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });
    const head = await home.database.log.position();
    for (const scope of [spaceId, otherSpaceId, accountId, Scope.universe.id]) {
        await new ReplicaSet(machine.database).wait(scope, head, controller.signal);
    }

    // ask for the documents no more
    const drop = () =>
        machine.database.transaction(
            async (transaction) =>
                await transaction
                    .update(document.table)
                    .set({ title: "Archived" })
                    .where(eq(document.table.id, requesting)),
        );

    return { home, machine, store, take, failures, refusals, closing, controller, drop };
}

test("report and drop refused follows", async () => {
    // follow the other space's documents
    const world = testSimulation().environment("test");
    const { machine, take, failures, closing, controller, drop } = await followNotes(world);

    // refuse the other space's documents at home, reported while a document still asks for them
    const refused = CallError.http("FORBIDDEN", { message: "refused" });
    closing(otherSpaceId).abort(refused);
    await expect
        .poll(() => {
            take();

            return failures;
        })
        .toEqual(["refused"]);

    // stop asking for them, which drops their replica
    await drop();
    await machine.database.log.waitUntil(
        async () => (await localReplicas(machine.database)) === LOCAL_REPLICAS,
        controller.signal,
    );
    take();
    expect(failures).toEqual(["refused"]);
});

test("follow a scope once its home learns of it", async () => {
    // follow the other space's documents
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { home, machine, store, take, failures, refusals, closing, controller } =
        await followNotes(world);

    // lose the space at its home, which the follow warns of without an exception
    const refused = SyncError.of("SCOPE_NOT_FOUND", `scope '${otherSpaceId}' not found`);
    closing(otherSpaceId).abort(refused);
    const warnings = async () =>
        (await Recording.read(simulation.telemetry)).logs.filter(
            (log) =>
                log.eventName === "destack.replica.failed" &&
                log.attributes["error.message"] === refused.message,
        ).length;
    await expect.poll(warnings).toBe(1);

    // let the home learn of it with a new document, and try again
    refusals.delete(otherSpaceId);
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: Identifier.create("document", world),
                scope: otherSpaceId,
                title: "Later",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    await store.sink.resume(otherSpaceId);
    const head = await home.database.log.position();
    await new ReplicaSet(machine.database).wait(otherSpaceId, head, controller.signal);
    const titles = await machine.database
        .select({ title: document.table.title })
        .from(document.table)
        .where(eq(document.table.scope, otherSpaceId));
    take();
    expect({ failures, titles }).toEqual({ failures: [], titles: [{ title: "Later" }] });
});

test("end waits on dropped shapes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow the other space's activity at a fixed key
    const activity = {
        scope: otherSpaceId,
        queries: [accountSpace.query({ scope: EVERY_SCOPE })],
    };

    // store an account and its two spaces at home, and a document of the first space on a machine
    const home = await TestDatabase.create(
        tablesOf({
            packages: [{ objects: { space: accountSpace, document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [accountSpace],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), machine.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await access.replicateScope(
        accountSpace.reference(accountId, otherSpaceId),
        accountSpace.policy,
    );
    const requesting = Identifier.create("document", world);
    await machine.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: requesting,
                scope: spaceId,
                title: "Notes",
                createdAt: 1,
                updatedAt: 1,
            }),
    );

    // publish the feed, confirming positions to every replica except the other space's
    const feed = new Feed(home.database, [...accessTables, accountSpace.table, ...document.tables]);
    const published = FeedPublisher.of(
        feed,
        (subscription) => store.source.buildReplica(subscription).queries,
    );
    const documents = Shape.replicaName(DURABLE_PUBLICATION);
    const publisher: sync.Publisher = {
        stream: published.stream,
        request: async (subscription) => {
            if (subscription.name === documents && subscription.waiting !== undefined) {
                return;
            }
            await published.request(subscription);
        },
    };

    // follow the other space's activity, and its documents while the document asks for them
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [accountSpace, document],
            shapes: [
                activity,
                Shape.per(document, {
                    parameters: async () => undefined,
                    shape: async (row) =>
                        row.title === "Notes"
                            ? { scope: otherSpaceId, queries: [document.query()] }
                            : undefined,
                }),
            ],
        }),
        publisher: () => publisher,
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });

    // follow the replicas to the home's head
    const controller = new AbortController();
    const loop = new ControlLoop(machine.database, [store.syncing()]);
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });
    const followed = await home.database.log.position();
    for (const scope of [spaceId, otherSpaceId, accountId, Scope.universe.id]) {
        await new ReplicaSet(machine.database).wait(scope, followed, controller.signal);
    }

    // commit a document of the first space at home, outside both replicas of the other space
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: Identifier.create("document", world),
                scope: spaceId,
                title: "Elsewhere",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const head = await home.database.log.position();

    // wait for the head at the other space, held back by its stale replica
    const waiting = store.wait(
        { scope: otherSpaceId, ...head },
        world.clock.timeout(REPLICA_MILLISECONDS),
    );

    // stop asking for the other space's documents, which reshapes its replica to the activity alone
    await machine.database.transaction(
        async (transaction) =>
            await transaction
                .update(document.table)
                .set({ title: "Archived" })
                .where(eq(document.table.id, requesting)),
    );

    // reach the head through the replica, which follows the activity alone
    await waiting;
    expect({
        followed: (await store.sink.followed()).map(({ subscription }) => [
            subscription.name,
            subscription.scope,
        ]),
    }).toEqual({
        followed: [
            [ObjectSink.chainName(spaceId), spaceId],
            [Shape.replicaName(DURABLE_PUBLICATION), otherSpaceId],
        ],
    });
});

test("reach outside watermarks at once", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const { homeDatabase, store } = await followDocuments(world);

    // write at home outside the replica's queries: a document of the first space
    await homeDatabase.database.transaction(
        async (transaction) =>
            await transaction.insert(document.table).values({
                id: Identifier.create("document", world),
                scope: spaceId,
                title: "Elsewhere",
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const head = await homeDatabase.database.log.position();

    // wait for the head well before the feed's heartbeat would publish it
    const start = world.clock.now();
    await store.wait(
        { scope: otherSpaceId, ...head },
        world.clock.timeout(HEARTBEAT_MILLISECONDS / 2),
    );
    expect(world.clock.now() - start < HEARTBEAT_MILLISECONDS).toBe(true);
});

test("log nothing for an aborted wait", async () => {
    // follow the documents until synced
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { homeDatabase, store } = await followDocuments(world);

    // abort a wait for an unreached position
    const head = await homeDatabase.database.log.position();
    const ahead = { scope: otherSpaceId, ...head, sequence: head.sequence + 1000 };
    const controller = new AbortController();
    const reason = new DOMException("the caller left", "AbortError");
    const waiting = store.wait(ahead, controller.signal).catch((error: unknown) => error);
    controller.abort(reason);
    const failure = await waiting;

    // log nothing
    const waited = worldTelemetry(world)
        .records()
        .filter((record) => record.event === "destack.replica.waited");
    expect({ failure, waited }).toEqual({
        failure: reason,
        waited: [],
    });
});

test("record abandoned waits", async () => {
    // follow the documents until synced
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { homeDatabase, machine, store, documents } = await followDocuments(world);
    const [replicated] = await new ReplicaSet(machine.database).homes([
        { name: documents, scope: otherSpaceId },
    ]);

    // wait for a position the home never reaches, giving up after a second
    const head = await homeDatabase.database.log.position();
    const ahead = { scope: otherSpaceId, ...head, sequence: head.sequence + 1000 };
    const waiting = store.wait(ahead, world.clock.timeout(1000)).catch((error: unknown) => error);
    await simulation.jump(world.clock.now() + 1000);
    const failure = await waiting;

    // record the late replica, the watermark and the wait
    const waited = worldTelemetry(world)
        .records()
        .filter((record) => record.event === "destack.replica.waited");
    expect({ failure, waited }).toEqual({
        failure: new DOMException("signal timed out", "TimeoutError"),
        waited: [
            {
                scope: "@destack/object",
                event: "destack.replica.waited",
                severity: "WARN",
                attributes: {
                    "destack.replica.name": documents,
                    "destack.replica.scope": otherSpaceId,
                    "destack.replica.log": head.log,
                    "destack.replica.sequence": present(replicated?.home, "the replica's home")
                        .sequence,
                    "destack.watermark.log": head.log,
                    "destack.watermark.epoch": head.epoch,
                    "destack.watermark.sequence": ahead.sequence,
                    "destack.wait.duration": 1000,
                },
            },
        ],
    });
});

test("replicate grants into the space", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store alice's grant to the space's installation, and another's grant to one elsewhere, at home
    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const machine = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [lease],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), machine.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    const granted = await access.replicateGrant(
        alice,
        principal.installation.reference(
            spaceId,
            "installation-01996ab0-0000-7000-8000-0000000000b1",
        ),
        [{ permission: document.permission("read"), scope: spaceId }],
    );
    await access.replicateGrant(
        alice,
        principal.installation.reference(
            otherSpaceId,
            "installation-01996ab0-0000-7000-8000-0000000000b2",
        ),
        [{ permission: document.permission("read"), scope: otherSpaceId }],
    );

    // follow the space's replicas from home
    const feed = new Feed(home.database, accessTables);
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document]),
        remote: TestRemote.of(
            FeedPublisher.of(
                feed,
                (subscription) => store.source.buildReplica(subscription).queries,
            ),
        ),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: document.package },
    });
    const controller = new AbortController();
    const loop = new ControlLoop(machine.database, [store.syncing()]);
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });
    const head = await home.database.log.position();
    await new ReplicaSet(machine.database).wait(Scope.universe.id, head, controller.signal);

    // retain only the grant to the space's installation
    const remaining = await machine.database.select({ id: accessGrant.id }).from(accessGrant);
    expect(remaining.map((row) => row.id)).toEqual([granted.id]);
});

test("serve woken stores from their synced chain", async () => {
    // insert an account and its space at home, both databases on the world's clock
    const simulation = testSimulation();
    const { clock } = simulation;
    const world = simulation.environment("test");
    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const installed = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);

    // serve the space over the installation's database under an hour's heartbeat
    const events = await testEvents(installed.database, world);
    const feed = new Feed(home.database, accessTables, { heartbeat: 3_600_000 });
    const open = async (pages: Promise<unknown>): Promise<ObjectStore> => {
        const published = FeedPublisher.of(
            feed,
            (subscription) => store.source.buildReplica(subscription).queries,
        );
        const store: ObjectStore = new ObjectStore({
            chain: async () => ({ kind: "follower", parent: accountId }),
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf([document]),
            remote: TestRemote.of({
                ...published, // block the chain's pages until released
                async *stream(subscription, signal) {
                    if (subscription.name === ObjectSink.chainName(spaceId)) {
                        await pages;
                    }
                    yield* published.stream(subscription, signal);
                },
            }),
            callKey: testCallKey,
            events,
            origin: { package: document.package },
        });

        return store;
    };
    const start = (store: ObjectStore, signal: AbortSignal) => {
        const loop = new ControlLoop(installed.database, [store.syncing()]);
        const tasks = new TaskGroup(signal);
        tasks.run((running) => loop.run(running));

        return tasks;
    };

    // follow the chain once, then stop as an evicted worker does and let a minute pass
    const first = new AbortController();
    const followed = await open(Promise.resolve());
    const firstFollow = start(followed, first.signal);
    const isComplete = async () => {
        const gates = await followed.sink.gates();
        const current = await Promise.all(
            gates.map(
                async (subscription) =>
                    new ReplicaSet(installed.database).isLive(
                        subscription.name,
                        subscription.scope,
                        LAG_MILLISECONDS,
                    ) && (await new ReplicaSet(installed.database).isCurrent(subscription)),
            ),
        );

        return gates.length > 0 && current.every(Boolean);
    };
    await expect.poll(isComplete).toBe(true);
    first.abort();
    await firstFollow.join();
    await simulation.jump(clock.now() + 60_000);

    // wake a store over the same database, blocking the chain's pages
    const pages = Promise.withResolvers<void>();
    const woken = await open(pages.promise);
    const handle = definePackage({
        ...testIdentity,
        objects: [document],
    });
    const implemented = woken.implement(handle, []);
    const ready = present(implemented.ready, "the readiness wait");
    const waking = new AbortController();
    onTestFinished(() => waking.abort());
    const following = start(woken, waking.signal);

    // serve before the chain's pages arrive, as the chain synced once already
    await abortable(ready(waking.signal), world.clock.timeout(5000));
    pages.resolve();
    waking.abort();
    await following.join();
});

test("keep the chain rows while a follower becomes the home", async () => {
    // insert an account and its space at home
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const installed = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);

    // serve the space as a follower of its chain, then as its home
    const events = await testEvents(installed.database, world);
    const feed = new Feed(home.database, accessTables);
    const chains = async () =>
        (await sync.ReplicaSet.subscriptions(installed.database.snapshot(), "pull")).map(
            (subscription) => subscription.scope,
        );
    const serve = async (kind: "follower" | "home") => {
        const store: ObjectStore = new ObjectStore({
            chain: async () => ({ kind, parent: accountId }),
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf([document]),
            remote: TestRemote.of(
                FeedPublisher.of(
                    feed,
                    (subscription) => store.source.buildReplica(subscription).queries,
                ),
            ),
            callKey: testCallKey,
            events,
            origin: { package: document.package },
        });
        const tasks = new TaskGroup();
        tasks.run((signal) => new ControlLoop(installed.database, [store.syncing()]).run(signal));
        await expect.poll(chains).toEqual([kind === "home" ? accountId : spaceId]);
        await store.ready(world.clock.timeout(5000));
        await tasks.close();
    };
    await serve("follower");

    // promote the space's row as a move does, then serve the space as its home
    await installed.database.transaction(
        async (transaction) =>
            await new ReplicaSet(transaction).release(Scope.table, [{ scope: spaceId }]),
    );
    const position = await installed.database.log.position();
    await serve("home");

    // expect the account's and the space's rows throughout
    const changes = await installed.database.log.read({
        tables: [Scope.table],
        after: position.sequence,
    });
    expect({
        deleted: changes.changes.flatMap((change) =>
            change.operation === "delete" ? [change.before["scope"]] : [],
        ),
        scopes: (await installed.database.select({ scope: Scope.table.scope }).from(Scope.table))
            .map((row) => row.scope)
            .toSorted(),
    }).toEqual({ deleted: [], scopes: [accountId, spaceId] });
});

test("follow without methods", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account and its space at home, and a database with access replicas
    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const follower = await TestDatabase.create(
        [...accessTables, lock, ...BLOB_TABLES, replicaRequest, shapeFollower],
        {
            environment: world,
            isMigrated: true,
        },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), follower.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);

    // follow the universe's rows the space reads, without a journal
    const feed = new Feed(home.database, accessTables);
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([]),
        policies: [document],
        blobs: testBlobs(follower.database, world),
        remote: TestRemote.of(
            FeedPublisher.of(
                feed,
                (subscription) => store.source.buildReplica(subscription).queries,
            ),
        ),
        origin: { package: document.package },
    });
    const controller = new AbortController();
    const loop = new ControlLoop(follower.database, store.control(), {});
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });
    const head = await home.database.log.position();
    await new ReplicaSet(follower.database).wait(Scope.universe.id, head, controller.signal);

    // run only compaction, the blob collection and the replica follow, with no event log
    const sets = store.control();
    const controllers = sets.flatMap((set) => set.controllers);
    const cursors = sets.flatMap((set) => set.cursors);
    expect([controllers.map((each) => each.name), cursors.map((each) => each.name)]).toEqual([
        [
            "destack.replica.follow",
            "destack.follow_key.lapse",
            "destack.blob.collect",
            "destack.blob.pack",
        ],
        ["destack.replica.request"],
    ]);
});

test("replicate two spaces' chains", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account with two spaces at home, and another account
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space: accountSpace }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const declared = defineDatabase({
        name: "installed",
        ...tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [accountSpace],
            tables: [],
        }),
    });
    const installed = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(
        account.reference(Scope.universe.id, otherAccountId),
        account.policy,
    );
    for (const id of [spaceId, otherSpaceId]) {
        await new TestAccess(home.database, world).replicateScope(
            accountSpace.reference(accountId, id),
            accountSpace.policy,
        );
        await home.database.transaction(
            async (transaction) =>
                await transaction.insert(accountSpace.table).values(
                    Table.completeRow(
                        accountSpace.table,
                        Table.values(accountSpace.table, {
                            id,
                            scope: accountId,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                ),
        );
    }

    // let the installation read both spaces and replicate the first
    const source = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([accountSpace]),
        policies: [document],
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: document.package },
    });
    const fixture = new TestAccess(home.database, world);
    const subject = principal.installation.reference(followingSpaceId, followingId);
    const grant = (id: string, granted: "reader" | "replicator") =>
        fixture.replicateRelationship(accountSpace.reference(accountId, id), granted, subject, 1);
    await grant(spaceId, "reader");
    await grant(otherSpaceId, "reader");
    await grant(spaceId, "replicator");

    // replicate the universe's spaces to the installation, decided at home for it
    const follower = { subject, parent: Scope.universe.id };
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        // serve the documents in both spaces, the installation's partitions
        partitions: [spaceId, otherSpaceId],
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [accountSpace],
            shapes: [
                {
                    scope: Scope.universe.id,
                    queries: [accountSpace.query({ scope: EVERY_SCOPE })],
                },
            ],
        }),
        policies: [accountSpace],
        remote: TestRemote.of({
            request: (asked) => source.source.request(asked),
            stream: (asked, signal) =>
                source.source.replicate(asked, asked.after, follower, signal),
        }),
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: document.package },
    });
    const following = await followUniverse(replicating, home.database);

    // request the universe's rows and one replica of both spaces' chains via them
    const requests = (
        await replicating.sink.chains(followingSpaceId, replicating.database.snapshot())
    ).map((entry) => entry.subscription);
    const chains = present(
        requests.find((subscription) => subscription.name === ObjectSink.viaName(followingSpaceId)),
        "the chains' request",
    );

    // stream the first page of a request at home, refusing the second space until replicable
    const first = async (subscription: Subscription): Promise<Page | undefined> => {
        const pages = source.source.replicate(subscription, undefined, follower, following);
        const page = await pages.next();
        await pages.return(undefined);

        return page.done === true ? undefined : page.value;
    };
    const refused = await refusal(first({ ...chains, revision: FOLLOWER_REVISION }));
    await grant(otherSpaceId, "replicator");

    // replicate both chains, and refuse a scope between outside them
    const page = present(
        await first({ ...chains, revision: FOLLOWER_REVISION }),
        "the chains' first page",
    );
    const outside = await refusal(
        first({
            ...chains,
            parameters: { ...chains.parameters, between: [otherAccountId] },
            revision: FOLLOWER_REVISION,
        }),
    );
    expect({
        requests: requests.map((subscription) => [
            subscription.name,
            subscription.scope,
            subscription.target,
        ]),
        parameters: [chains.parameters["via"], chains.parameters["between"]],
        refused,
        scopes: new Set(
            page.changes
                .filter((change) => change.table === Scope.table[TABLE].sqlName)
                .map((change) => change.row["scope"]),
        ),
        outside,
    }).toEqual({
        requests: [
            [ObjectSink.chainName(followingSpaceId), Scope.universe.id, followingSpaceId],
            [ObjectSink.viaName(followingSpaceId), Scope.universe.id, followingSpaceId],
        ],
        parameters: [[spaceId, otherSpaceId], [accountId]],
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.replicate' is forbidden: installation 'space-01996ab0-0000-7000-8000-000000000005/installation-01996ab0-0000-7000-8000-000000000006' cannot replicate space 'account-01996ab0-0000-7000-8000-000000000001/space-01996ab0-0000-7000-8000-000000000003'",
        ],
        scopes: new Set([accountId, spaceId, otherSpaceId]),
        outside: [
            "NOT_FOUND",
            "SCOPE_NOT_FOUND",
            `replicated scopes in '${otherAccountId}' not found`,
        ],
    });
});

test("refuse unvia'd chain follows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account with a space at home
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space: accountSpace }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => home.close());
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(accountSpace.table).values({
                id: spaceId,
                scope: accountId,
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const source = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([accountSpace]),
        policies: [document],
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: document.package },
    });

    // request the account's chain below the space as an installation living in it, with no via
    const subject = principal.installation.reference(spaceId, followingId);
    const subscription = source.source.chainPublication.subscription({
        name: ObjectSink.chainName(spaceId),
        scope: spaceId,
        target: spaceId,
        parameters: {
            scopes: [spaceId, accountId, Scope.universe.id],
            local: [],
            replicated: [{ scope: accountId, types: [] }],
            via: [],
            between: [],
        },
    });
    const first = async (): Promise<Page | undefined> => {
        const pages = source.source.relay(
            { ...subscription, revision: FOLLOWER_REVISION },
            subjectContext(subject, spaceId, { environment: world }),
        );
        const page = await pages.next();
        await pages.return(undefined);

        return page.done === true ? undefined : page.value;
    };

    // refuse it until the installation may replicate the space, then replicate the account's chain
    const refused = await refusal(first());
    await access.replicateRelationship(
        accountSpace.reference(accountId, spaceId),
        "replicator",
        subject,
        1,
    );
    const page = present(await first(), "the chain's first page");

    // refuse claiming a chain beyond the scopes containing the follower's
    const claim = (scopes: readonly string[], replicated: readonly string[]) =>
        refusal(
            source.source
                .relay(
                    {
                        ...source.source.chainPublication.subscription({
                            name: ObjectSink.chainName(spaceId),
                            scope: spaceId,
                            target: spaceId,
                            parameters: {
                                scopes,
                                local: [],
                                replicated: replicated.map((scope) => ({ scope, types: [] })),
                                via: [],
                                between: [],
                            },
                        }),
                        revision: FOLLOWER_REVISION,
                    },
                    subjectContext(subject, spaceId, { environment: world }),
                )
                .next(),
        );
    const claimed = await claim([spaceId, FOREIGN_ACCOUNT], [accountId]);

    // refuse replicating a scope outside the scopes containing the follower's
    const reached = await claim([spaceId, accountId], [FOREIGN_ACCOUNT]);
    expect({
        refused,
        claimed,
        reached,
        scopes: new Set(
            page.changes
                .filter((change) => change.table === Scope.table[TABLE].sqlName)
                .map((change) => change.row["scope"]),
        ),
    }).toEqual({
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.replicate' is forbidden: installation 'space-01996ab0-0000-7000-8000-000000000002/installation-01996ab0-0000-7000-8000-000000000006' cannot replicate space 'account-01996ab0-0000-7000-8000-000000000001/space-01996ab0-0000-7000-8000-000000000002'",
        ],
        claimed: ["NOT_FOUND", "SCOPE_NOT_FOUND", `'${spaceId}' in '${FOREIGN_ACCOUNT}' not found`],
        reached: ["NOT_FOUND", "SCOPE_NOT_FOUND", `'${spaceId}' in '${FOREIGN_ACCOUNT}' not found`],
        scopes: new Set([accountId]),
    });
});

test("replicate a partition's chain", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account with a space at home, which has no row of the installation's partition
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space: accountSpace }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => home.close());
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(accountSpace.table).values({
                id: spaceId,
                scope: accountId,
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const source = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([accountSpace]),
        policies: [document],
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: document.package },
    });

    // request the chain via the space below a partition of the installation living in it
    const subject = principal.installation.reference(spaceId, followingId);
    const partition = "tunnel-01996ab0-0000-7000-8000-000000000007";
    const subscription = source.source.chainPublication.subscription({
        name: ObjectSink.viaName(partition),
        scope: Scope.universe.id,
        target: partition,
        parameters: {
            scopes: [],
            local: [],
            replicated: [{ scope: Scope.universe.id, types: [] }],
            via: [spaceId],
            between: [accountId],
        },
    });
    const first = async (): Promise<Page | undefined> => {
        const pages = source.source.relay(
            { ...subscription, revision: FOLLOWER_REVISION },
            subjectContext(subject, spaceId, { environment: world }),
        );
        const page = await pages.next();
        await pages.return(undefined);

        return page.done === true ? undefined : page.value;
    };

    // refuse it until the installation may replicate the space, then replicate the space's chain
    const refused = await refusal(first());
    await access.replicateRelationship(
        accountSpace.reference(accountId, spaceId),
        "replicator",
        subject,
        1,
    );
    const page = present(await first(), "the chain's first page");

    // refuse claiming a chain beyond the via scopes' chains
    const claiming = source.source.chainPublication.subscription({
        name: ObjectSink.viaName(partition),
        scope: Scope.universe.id,
        target: partition,
        parameters: {
            scopes: [FOREIGN_ACCOUNT],
            local: [],
            replicated: [{ scope: Scope.universe.id, types: [] }],
            via: [spaceId],
            between: [accountId],
        },
    });
    const claimed = await refusal(
        source.source
            .relay(
                { ...claiming, revision: FOLLOWER_REVISION },
                subjectContext(subject, spaceId, { environment: world }),
            )
            .next(),
    );
    expect({
        refused,
        claimed,
        scopes: new Set(
            page.changes
                .filter((change) => change.table === Scope.table[TABLE].sqlName)
                .map((change) => change.row["scope"]),
        ),
    }).toEqual({
        refused: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'space.replicate' is forbidden: installation 'space-01996ab0-0000-7000-8000-000000000002/installation-01996ab0-0000-7000-8000-000000000006' cannot replicate space 'account-01996ab0-0000-7000-8000-000000000001/space-01996ab0-0000-7000-8000-000000000002'",
        ],
        claimed: [
            "NOT_FOUND",
            "SCOPE_NOT_FOUND",
            `'${partition}' in '${FOREIGN_ACCOUNT}' not found`,
        ],
        scopes: new Set([accountId, spaceId]),
    });
});

test("skip via for subject rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a space replicated into an installation's database by a follow on alice's behalf
    const declared = defineDatabase({
        name: "installed",
        ...tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [accountSpace],
            tables: [],
        }),
    });
    const installed = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => installed.close());
    const { database } = installed;
    const alice = principal.user.reference(Scope.universe.id, Identifier.create("user", world));
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accountSpace.table).values({
                id: spaceId,
                scope: accountId,
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const name = `activity:${spaceId}`;
    await database.transaction(async (transaction) => {
        const table = accountSpace.table[TABLE].sqlName;
        await transaction.insert(sync.replica).values({ name, scope: spaceId, tables: [table] });
        await transaction.insert(sync.replicaScope).values({
            name,
            scope: spaceId,
            table,
            living: spaceId,
        });
    });
    await database.transaction(
        async (transaction) =>
            await transaction.insert(sync.replicaSubscription).values(
                sync.ReplicaSet.subscriptionColumns(
                    { name, scope: spaceId },
                    {
                        name,
                        publication: "durable",
                        scope: spaceId,
                        target: followingSpaceId,
                        parameters: {},
                        subject: alice,
                    },
                    "caller",
                    "pull",
                ),
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(sync.replicaKey).values({
                name,
                scope: spaceId,
                table: accountSpace.table[TABLE].sqlName,
                key: Key.name(accountSpace.table, { id: spaceId, scope: accountId }),
                concealed: [],
            }),
    );

    // list the installation's chains below its space
    const store = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(followingSpaceId),
        servers: serversOf([document], { follows: [accountSpace] }),
        policies: [accountSpace],
        remote: TestRemote.of({ stream: async function* () {}, request: async () => {} }),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: document.package },
    });
    const vias = (await store.sink.chains(followingSpaceId, database.snapshot()))
        .map((entry) => entry.subscription)
        .filter((subscription) =>
            subscription.name.startsWith(ObjectSink.viaName(followingSpaceId)),
        )
        .map((subscription) => [
            subscription.name,
            subscription.subject,
            subscription.parameters["via"],
        ]);

    // request no via chain, leaving alice's space to its source
    expect(vias).toEqual([]);
});

test("wait only for chain replicas", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // follow documents, spaces, activity and accounts
    const alice = principal.user.reference(Scope.universe.id, Identifier.create("user", world));
    const declared = {
        scope: Scope.universe.id,
        queries: [
            accountSpace.query({ scope: EVERY_SCOPE }),
            document.query({ scope: EVERY_SCOPE }),
        ],
    };
    const behalf = {
        scope: Scope.universe.id,
        queries: [accountSpace.query({ scope: EVERY_SCOPE })],
        subject: alice,
    };
    const elsewhere = {
        scope: spaceId,
        queries: [accountSpace.query({ scope: EVERY_SCOPE })],
        subject: alice,
    };
    const shapes = [declared, behalf, elsewhere];
    const installed = await TestDatabase.create(
        defineDatabase({
            name: "installed",
            ...tablesOf({
                packages: [objectPackage, { objects: { document }, tables: [] }],
                follows: [accountSpace, document, account],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => installed.close());
    const { database } = installed;

    // serve the installation's store, whose publisher refuses every follow, with an accounts key a use acquired
    const store = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(followingSpaceId),
        servers: serversOf([document], { follows: [accountSpace, account], shapes }),
        policies: [accountSpace],
        publisher: () => ({
            request: async () => {},
            stream: async function* () {
                yield* [];
                throw CallError.http("FORBIDDEN", {
                    message:
                        "permission 'node.follow' is forbidden: user 'universe/user-1' cannot follow node 'space-1/node-1'",
                });
            },
        }),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: document.package },
    });
    await database.transaction((transaction) =>
        transaction
            .insert(shapeFollower)
            .values(
                Table.completeRow(
                    shapeFollower,
                    Table.values(shapeFollower, {
                        scope: Scope.universe.id,
                        queries: canonicalize([account.query({})]),
                        subject: canonicalize(store.principal),
                        follower: STORE_FOLLOWER,
                        expiresAt: world.clock.now() + 60_000,
                    }),
                ),
            )
            .execute(),
    );

    // gate on the chain alone, listing the store's universe follows, the documents with the acquired accounts, and alice's two without gating
    const listed = await present(store.subscriber, "the store's subscriber").subscriptions(
        database.snapshot(),
    );
    const gates = (await store.sink.gates()).map((subscription) => subscription.name);
    expect([listed.length, gates]).toEqual([4, [ObjectSink.chainName(followingSpaceId)]]);
});

test("request the chain again once the store serves another type", async () => {
    // open a space database with the documents' and remarks' tables
    const world = testSimulation().environment("test");
    const installed = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document, remark }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => installed.close());

    // list the requests of the space's store over the database, serving the documents alone
    const store = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document]),
        publisher: () => ({ request: async () => {}, stream: async function* () {} }),
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: document.package },
    });
    const requesting = () => ({
        controllers: [],
        projections: [],
        cursors: [store.sink.cursor(present(store.subscriber, "the store's subscriber"))],
    });
    const loop = new ControlLoop(installed.database, [requesting()]);
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    onTestFinished(() => tasks.close());
    await loop.idle();

    // read the local types the chain's request lists
    const local = async () => {
        const [chain] = await installed.database
            .snapshot()
            .read(replicaRequest)
            .findMany({ where: { key: { like: "chain/%" } } });
        const { parameters } = present(chain, "the chain's request").subscription;

        return LOCAL.parse(parameters).local;
    };
    const tables = () => nth(requesting().cursors, 0).tables.map((table) => table[TABLE].sqlName);
    const before = { local: await local(), tables: tables() };

    // serve the remarks too, which changes no watched table, and list the chain again
    store.apply(serversOf([document, remark]), []);
    loop.update([requesting()]);
    await loop.idle();
    const after = { local: await local(), tables: tables() };

    // list the remarks beside the documents, over the same tables
    const documents = { packageId: document.package.id, type: document.name };
    const remarks = { packageId: remark.package.id, type: remark.name };
    expect({ before, after }).toEqual({
        before: { local: [documents], tables: before.tables },
        after: { local: [documents, remarks], tables: before.tables },
    });
});

test("serve on a confirmed chain", async () => {
    // insert an account and its space at home, and declare the documents the store follows at the universe
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const home = await TestDatabase.create(accessTables, { environment: world, isMigrated: true });
    const installed = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { document }, tables: [] }],
            follows: [accountSpace, document],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);

    // serve the space, its chain from home and its followed documents from a source that never answers
    const feed = new Feed(home.database, accessTables, { heartbeat: 3_600_000 });
    const chain = ObjectSink.chainName(spaceId);
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([document], {
            follows: [accountSpace],
            shapes: [DOCUMENTS_SHAPE],
        }),
        remote: TestRemote.of({
            ...FeedPublisher.of(
                feed,
                (subscription) => store.source.buildReplica(subscription).queries,
            ),
            async *stream(subscription, signal) {
                if (subscription.name !== chain) {
                    await waitAborted(signal);
                }
                yield* FeedPublisher.of(
                    feed,
                    (followed) => store.source.buildReplica(followed).queries,
                ).stream(subscription, signal);
            },
        }),
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: document.package },
    });

    // follow both, and serve once the chain is confirmed
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const following = new TaskGroup(stopping.signal);
    following.run((signal) =>
        new ControlLoop(installed.database, [store.syncing()], {}).run(signal),
    );
    const ready = present(
        store.implement(
            definePackage({
                ...testIdentity,
                objects: [document],
            }),
            [],
        ).ready,
        "the readiness wait",
    );
    await ready(stopping.signal);
    const followed = new Set(
        (await store.sink.followed()).map(({ subscription }) => subscription.name),
    );
    stopping.abort();
    await following.join();
    expect([...followed].toSorted()).toEqual(
        [chain, Shape.replicaName(DURABLE_PUBLICATION)].toSorted(),
    );
});

test("replicate a declared scoped table", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account with two spaces and a document in each at home
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space: accountSpace, document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const declared = defineDatabase({
        name: "installed",
        ...tablesOf({
            packages: [objectPackage, { objects: { remark }, tables: [] }],
            follows: [accountSpace, document],
            tables: [],
        }),
    });
    const installed = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    for (const id of [spaceId, otherSpaceId]) {
        await access.replicateScope(accountSpace.reference(accountId, id), accountSpace.policy);
        await home.database.transaction(
            async (transaction) =>
                await transaction.insert(accountSpace.table).values(
                    Table.completeRow(
                        accountSpace.table,
                        Table.values(accountSpace.table, {
                            id,
                            scope: accountId,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                ),
        );
        await home.database.transaction(
            async (transaction) =>
                await transaction.insert(document.table).values(
                    Table.completeRow(
                        document.table,
                        Table.values(document.table, {
                            id: schema
                                .identifier("document")
                                .parse(`document-${id.slice("space-".length)}`),
                            scope: id,
                            title: id,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                ),
        );
    }

    // let the installation read and replicate the first space only
    const source = await ObjectStore.memory(accountSpace.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([accountSpace, document]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: document.package },
    });
    const fixture = new TestAccess(home.database, world);
    const subject = principal.installation.reference(followingSpaceId, followingId);
    const followedSpace = accountSpace.reference(accountId, spaceId);
    const reading = await fixture.replicateRelationship(followedSpace, "reader", subject, 1);
    await fixture.replicateRelationship(followedSpace, "replicator", subject, 1);

    // follow the universe's rows and the followed space's chain from home, as the installation
    const follower = { subject, parent: Scope.universe.id };
    const uplink = TestRemote.of({
        request: (asked) => source.source.request(asked),
        stream: (asked, signal) => source.source.replicate(asked, asked.after, follower, signal),
    });
    const following = await testServerContext(remark.package, followingSpaceId, world);
    const followingServer = {
        ...following,
        installation: schema.identifier("installation").parse(followingId),
        remote: uplink,
        connect: () => uplink,
    };
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        // serve the remarks in both spaces, the installation's partitions
        partitions: [followingSpaceId, spaceId, otherSpaceId],
        environment: world,
        server: followingServer,
        servers: testInstalled(
            followingServer,
            serversOf([remark], {
                follows: [accountSpace, document],
                shapes: [
                    {
                        scope: Scope.universe.id,
                        queries: [
                            accountSpace.query({ scope: EVERY_SCOPE }),
                            document.query({ scope: EVERY_SCOPE }),
                        ],
                    },
                ],
            }),
        ),
        policies: [accountSpace, document],
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: document.package },
    });
    const controller = new AbortController();
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) =>
        new ControlLoop(installed.database, [replicating.syncing()], {}).run(signal),
    );
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });

    // receive the followed space's document, then lose it once the installation may no longer read the space
    const documents = () =>
        installed.database.select({ scope: document.table.scope }).from(document.table);
    await installed.database.log.waitUntil(
        async () => (await documents()).length > 0,
        world.clock.timeout(REPLICA_MILLISECONDS),
    );
    const followed = await documents();
    await home.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, reading)),
    );
    await installed.database.log.waitUntil(
        async () => (await documents()).length === 0,
        world.clock.timeout(REPLICA_MILLISECONDS),
    );
    expect({ followed, left: await documents() }).toEqual({
        followed: [{ scope: spaceId }],
        left: [],
    });
});

/** The store's replica of its chain with the grants into its space, as a name and scope. */
const LOCAL_REPLICAS = JSON.stringify([[ObjectSink.chainName(spaceId), spaceId]]);

/** List a database's replicas as their names and scopes, to compare with the store's. */
async function localReplicas(database: DatabaseConnection): Promise<string> {
    const replicas = (await ReplicaSet.subscriptions(database.snapshot(), "pull"))
        .map((replica) => [replica.name, replica.scope])
        .toSorted((left, right) => left.join().localeCompare(right.join()));

    return JSON.stringify(replicas);
}

/** Read the scope a replica controller's key follows. */
function readScope(key: string): string | undefined {
    return key.split(" ")[1];
}

test("replicate related accounts' chains", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store two accounts at home, the first readable by the installation
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { account }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const declared = defineDatabase({
        name: "installed",
        ...tablesOf({
            packages: [objectPackage, { objects: { annotation }, tables: [] }],
            follows: [account],
            tables: [],
        }),
    });
    const installed = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    for (const id of [accountId, otherAccountId]) {
        await access.replicateScope(account.reference(Scope.universe.id, id), account.policy);
        await home.database.transaction(
            async (transaction) =>
                await transaction.insert(account.table).values(
                    Table.completeRow(
                        account.table,
                        Table.values(account.table, {
                            id,
                            scope: Scope.universe.id,
                            createdAt: 1,
                            updatedAt: 1,
                        }),
                    ),
                ),
        );
    }
    const subject = principal.installation.reference(followingSpaceId, followingId);
    await access.replicateRelationship(
        account.reference(Scope.universe.id, accountId),
        "reader",
        subject,
        1,
    );

    // replicate the universe's accounts to the installation, decided at home for it
    const source = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([account]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: account.package },
    });
    const follower = { subject, parent: Scope.universe.id };
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(followingSpaceId),
        servers: serversOf([annotation], {
            follows: [account],
            shapes: [{ scope: Scope.universe.id, queries: [account.query({})] }],
        }),
        policies: [account],
        remote: TestRemote.of({
            request: (asked) => source.source.request(asked),
            stream: (asked, signal) =>
                source.source.replicate(asked, asked.after, follower, signal),
        }),
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: annotation.package },
    });
    await followUniverse(replicating, home.database);

    // request one replica of the readable account's chain and the installation's space
    const requests = (
        await replicating.sink.chains(followingSpaceId, replicating.database.snapshot())
    ).map((entry) => entry.subscription);
    const chains = present(
        requests.find((subscription) => subscription.name === ObjectSink.viaName(followingSpaceId)),
        "the chains' request",
    );
    expect({
        requests: requests.map((subscription) => [
            subscription.name,
            subscription.scope,
            subscription.target,
        ]),
        via: chains.parameters["via"],
    }).toEqual({
        requests: [
            [ObjectSink.chainName(followingSpaceId), followingSpaceId, followingSpaceId],
            [ObjectSink.viaName(followingSpaceId), Scope.universe.id, followingSpaceId],
        ],
        via: [accountId],
    });
});

test("replicate an account another replica included first", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store an account at home that the installation reads
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { account }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const declared = defineDatabase({
        name: "installed",
        ...tablesOf({
            packages: [objectPackage, { objects: { annotation }, tables: [] }],
            follows: [account],
            tables: [],
        }),
    });
    const installed = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([home.close(), installed.close()]);
    });
    const access = new TestAccess(home.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(account.table).values(
                Table.completeRow(
                    account.table,
                    Table.values(account.table, {
                        id: accountId,
                        scope: Scope.universe.id,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );
    const subject = principal.installation.reference(followingSpaceId, followingId);
    await access.replicateRelationship(
        account.reference(Scope.universe.id, accountId),
        "reader",
        subject,
        1,
    );

    // serve the accounts at home, and record the first chain request via the account
    const source = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([account]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: account.package },
    });
    const follower = { subject, parent: Scope.universe.id };
    const chain = ObjectSink.viaName(followingSpaceId);
    const followed = Promise.withResolvers<unknown>();
    const publisher = TestRemote.of({
        request: (asked: Subscription) => source.source.request(asked),
        stream: async function* (asked: Subscription, signal: AbortSignal) {
            // stream the universe's rows from home
            if (asked.name !== chain) {
                yield* source.source.replicate(asked, asked.after, follower, signal);
            }
            // record a chain request via the account and leave it open
            else {
                const via = asked.parameters["via"];
                if (Array.isArray(via) && via.includes(accountId)) {
                    followed.resolve(via);
                }
                await waitAborted(signal);
            }
        },
    });

    // replicate the universe's rows under another name first, as a residents replica does
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(followingSpaceId),
        servers: serversOf([annotation], { follows: [account], shapes: [ACCOUNTS_SHAPE] }),
        policies: [account],
        remote: publisher,
        callKey: testCallKey,
        events: await testEvents(installed.database, world),
        origin: { package: annotation.package },
    });
    const residents = {
        ...Shape.subscription(
            [{ scope: Scope.universe.id, queries: [account.query({})] }],
            [account],
            { target: followingSpaceId },
        ),
        name: "residents",
    };
    const early = new AbortController();
    const replicated = replicating.source.buildReplica(residents).follow(
        installed.database,
        (from, signal) =>
            publisher.stream(
                {
                    ...residents,
                    ...from,
                    revision: FOLLOWER_REVISION,
                },
                signal,
            ),
        early.signal,
        {
            subscription: {
                ...residents,
                revision: FOLLOWER_REVISION,
            },
            audience: replicating.source.durablePublication.audience,
            direction: "pull",
            synced: () => {},
            network: world.network,
        },
    );
    const head = await home.database.log.position();
    await new ReplicaSet(installed.database).wait(
        Scope.universe.id,
        head,
        world.clock.timeout(REPLICA_MILLISECONDS),
    );
    early.abort();
    await Promise.allSettled([replicated]);

    // run the replicas, whose universe replica then only records the account it shares with the other replica
    const controller = new AbortController();
    const loop = new ControlLoop(installed.database, [replicating.syncing()]);
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });

    // list the replicas again and follow the chain via the account
    const timeout = waitAborted(world.clock.timeout(REPLICA_MILLISECONDS)).then(
        () => "no chain via the account",
    );
    expect(await Promise.race([followed.promise, timeout])).toEqual([accountId]);
});

/** Follow a store's replicas of the universe until the test finishes. */
async function followUniverse(
    replicating: ObjectStore,
    home: DatabaseConnection,
): Promise<AbortSignal> {
    // follow the store's replicas of the universe's rows, and of the grants delegated into it
    const { keys, tasks } = await followReplicas(replicating, {
        isFollowed: (key) => readScope(key) === Scope.universe.id,
    });
    onTestFinished(() => tasks.close());

    // wait for each followed replica to arrive at the home's head, by the name and scope of its key
    const head = await home.log.position();
    const followed = keys.map((key) => {
        const [name = "", scope = ""] = key.split(" ");

        return { name, scope };
    });
    await new ReplicaSet(replicating.database).waitAt(followed, head, tasks.signal);

    return tasks.signal;
}

test("require via for in-process followers", async () => {
    // store a region with a machine standing inside it, which the region lets its machines replicate
    const world = testSimulation().environment("test");
    const region = defineObject({
        name: "region",
        plural: "regions",
        title: t`${plural(argument("count"), { one: "region", other: "regions" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            permissions: { read: none(), replicate: contained(principal.machine) },
        },
    });
    const machine = defineObject({
        name: "machine",
        plural: "machines",
        title: t`${plural(argument("count"), { one: "machine", other: "machines" })}`,
        scope: region,
        fields: {},
        access: {
            represents: principal.machine,
            permissions: { read: none() },
        },
    });
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { region, machine }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => home.close());
    const regionId = schema
        .identifier("region")
        .parse("region-01996ab0-0000-7000-8000-00000000000a");
    const machineId = schema
        .identifier("machine")
        .parse("machine-01996ab0-0000-7000-8000-00000000000b");
    const fixture = new TestAccess(home.database, world);
    await fixture.replicateScope(region.reference(Scope.universe.id, regionId), region.policy);
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(machine.table).values({
                id: machineId,
                scope: regionId,
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const store = await ObjectStore.memory(
        accountSpace.reference(Scope.universe.id, otherSpaceId),
        {
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(otherSpaceId),
            servers: serversOf([accountSpace]),
            policies: [region, machine],
            callKey: testCallKey,
            events: await testEvents(home.database, world),
            origin: { package: accountSpace.package },
        },
    );

    // decide for the machine calling in process and remotely, and for the store's own principal
    const now = world.clock.now();
    const inside = principal.machine.reference(Scope.universe.id, machineId);
    const decide = (context: ReturnType<typeof AccessContext.of>) =>
        refusal(store.source.requireReplicateVia(regionId, context));
    expect({
        local: await decide(AccessContext.of(Caller.of(inside), now)),
        remote: await decide({
            ...AccessContext.of(Caller.of(inside), now),
            credential: {
                kind: "fixture",
                id: "fixture-1",
                audience: region.package.id,
                verifiedAt: now,
                expiresAt: now + 60_000,
            },
        }),
        own: await decide(AccessContext.of(Caller.of(store.principal), now)),
    }).toEqual({
        local: "done",
        remote: "done",
        own: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'region.replicate' is forbidden: space 'universe/space-01996ab0-0000-7000-8000-000000000003' cannot replicate region 'universe/region-01996ab0-0000-7000-8000-00000000000a'",
        ],
    });
});

/** Follow the other space's documents on a machine through their home until their replica syncs. */
async function followDocuments(world: Environment) {
    // store the other space's documents at their home, and follow them on a machine through the home's remote
    const homeDatabase = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space: accountSpace, document }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const machine = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { remark }, tables: [] }],
                follows: [document],
                tables: [lease],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([homeDatabase.close(), machine.close()]);
    });
    const access = new TestAccess(homeDatabase.database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(accountSpace.reference(accountId, spaceId), accountSpace.policy);
    await access.replicateScope(
        accountSpace.reference(accountId, otherSpaceId),
        accountSpace.policy,
    );
    const home: ObjectStore = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(otherSpaceId),
        servers: serversOf([document]),
        callKey: testCallKey,
        events: await testEvents(homeDatabase.database, world),
        origin: { package: document.package },
    });
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: accountId }),
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([remark], {
            follows: [document],
            shapes: [{ scope: otherSpaceId, queries: [document.query()] }],
        }),
        remote: home.asRemote(Caller.of(spacePrincipal(spaceId))),
        callKey: testCallKey,
        events: await testEvents(machine.database, world),
        origin: { package: remark.package },
    });

    // follow the replicas until the documents' replica is synced
    const controller = new AbortController();
    const loop = new ControlLoop(machine.database, [store.syncing()]);
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });
    const documents = Shape.replicaName(DURABLE_PUBLICATION);
    await machine.database.log.waitUntil(
        () => new ReplicaSet(machine.database).isSynced(documents, otherSpaceId),
        controller.signal,
    );

    return { homeDatabase, machine, store, documents };
}

/** Cards their owners mark in a space. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create({ fields: [] }) }),
);

/** A room inside the space, a separate partition. */
const room = defineObject({
    name: "room",
    plural: "rooms",
    title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
    scope: space,
    fields: {},
    container: "partition",
    access: {
        permissions: { read: none() },
    },
});

/** The room the scenarios serve a partition of. */
const ROOM = "room-01996ab0-0000-7000-8000-0000000000a3";

/** The package of the space's rooms. */
const roomsPackage = definePackage({
    ...testIdentity,
    objects: [room],
});

/** The database of the space's rooms. */
const roomsDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { room }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

/** A remote streaming and taking nothing, named by who it stands for. */
function idle(name: string): ObjectRemote {
    return TestRemote.of({
        request: async () => {},
        stream: () => {
            throw new TypeError(`'${name}' streams no replicas`);
        },
    });
}

/** The database of the space's cards. */
const cardsDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { card }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("route calls by partition", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store the space's cards, served by a store per partition it may serve
    const storage = await TestDatabase.create(cardsDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const events = await testEvents(storage.database, world);
    const serve = async (partition?: string) =>
        new ObjectStore({
            chain: async () => undefined,
            environment: world,
            principal: spacePrincipal(spaceId),
            servers: serversOf([card]),
            callKey: testCallKey,
            events,
            origin: { package: card.package },
            ...(partition === undefined ? {} : { partitions: [partition] }),
        });
    const create = (store: ObjectStore) =>
        request(
            store,
            card,
            "create",
            spaceId,
            {},
            userContext(users.frank, spaceId, { environment: world }),
        );

    // serve the space's partition, any partition, and refuse another partition's store
    const local = await create(await serve(spaceId));
    const any = await create(await serve());
    expect([
        local.scope,
        any.scope,
        await refusal(create(await serve("space-01996ab0-0000-7000-8000-0000000000a2"))),
    ]).toEqual([
        spaceId,
        spaceId,
        [
            "MISDIRECTED_REQUEST",
            "PARTITION_MOVED",
            `scope '${spaceId}' moved to partition '${spaceId}'`,
        ],
    ]);
});

test("follow root and partition chains", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create a room partitioning inside the space
    const storage = await TestDatabase.create(roomsDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    await new TestAccess(storage.database, world).replicateScope(
        room.reference(spaceId, ROOM),
        room.policy,
    );

    // serve the installation at its root and in the room, recording the publishers it calls
    const called: string[] = [];
    const machine = idle("machine");
    const root = idle("root");
    const subscriptions = async (partition: string) => {
        const installed: ServerContext = {
            ...(await testServerContext(PackageVersion.of(roomsPackage), spaceId, world)),
            partition,
            remote: machine,
            connect: (address, packageId) => {
                called.push(`${address} ${packageId}`);

                return root;
            },
        };
        const store = new ObjectStore({
            servers: testInstalled(installed, [testLocal(defineServer(roomsPackage, {}))]),
            chain: async () => ({
                kind: "follower",
                parent: partition === spaceId ? Scope.universe.id : spaceId,
            }),
            environment: world,
            origin: { package: PackageVersion.of(roomsPackage) },
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
            server: installed,
        });
        const subscriber = present(store.subscriber, "the store's subscriber");
        const entries = await subscriber.subscriptions(storage.database.snapshot());

        return entries.map((entry) => {
            const publisher = present(subscriber.publisher, "the publisher")(entry.home);

            return [
                entry.subscription.name,
                entry.subscription.scope,
                publisher === machine ? "machine" : publisher === root ? "root" : "other",
            ];
        });
    };

    // follow each chain in one replica of its target, which at the universe has the access grants delegated into it
    expect([await subscriptions(spaceId), await subscriptions(ROOM), called]).toEqual([
        [[`chain/${spaceId}`, spaceId, "machine"]],
        [[`chain/${ROOM}`, ROOM, "root"]],
        [`fixture--${spaceId} ${roomsPackage.id}`],
    ]);
});

test("list decided types", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store the space's cards and markers, with markers installed later
    const marker = defineObject({
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    });
    const declared = defineDatabase({
        name: "main",
        ...tablesOf({
            packages: [objectPackage, { objects: { card, marker }, tables: [] }],
            follows: [],
            tables: [],
        }),
    });
    const storage = await TestDatabase.create(declared, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const idles = { machine: idle("machine"), root: idle("root") };
    const chains = async (types: readonly ObjectType[], kind: "home" | "follower") => {
        const installed: ServerContext = {
            ...(await testServerContext(card.package, spaceId, world)),
            remote: idles.machine,
            connect: () => idles.root,
        };
        const store = new ObjectStore({
            servers: testInstalled(installed, serversOf(types)),
            chain: async () => ({ kind, parent: Scope.universe.id }),
            environment: world,
            origin: { package: card.package },
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
            server: installed,
        });
        const listed = await store.sink.chains(spaceId, storage.database.snapshot());

        return listed
            .map((entry) => entry.subscription)
            .filter((subscription) => subscription.publication !== DURABLE_PUBLICATION)
            .map((subscription) => [
                subscription.publication,
                subscription.scope,
                subscription.parameters,
            ]);
    };

    // list the chain subscriptions before and after installing markers, for a home and a follower
    const home = [await chains([card], "home"), await chains([card, marker], "home")];
    const follower = [await chains([card], "follower"), await chains([card, marker], "follower")];

    // carry the decided types in the chain subscription at its nearest scope, the installed marker beside the cards' packages, replicating the home's ancestors or the follower's chain
    const chain = (replicated: readonly string[], local: readonly ObjectType[]) => [
        "chain",
        replicated[0],
        {
            scopes: [spaceId, Scope.universe.id],
            local: local.map((type) => type.typeReference),
            replicated: replicated.map((scope) => ({ scope, types: [] })),
            via: [],
            between: [],
        },
    ];
    const ancestors = [Scope.universe.id];
    const chained = [spaceId, Scope.universe.id];
    expect({ home, follower }).toEqual({
        home: [[chain(ancestors, [card])], [chain(ancestors, [card, marker])]],
        follower: [[chain(chained, [card])], [chain(chained, [card, marker])]],
    });
});

test("derive shared partition roles", () => {
    // share a room through the roles, whose access lives in the room itself
    const shared = defineObject({
        name: "room",
        plural: "rooms",
        title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
        scope: space,
        fields: {},
        container: "partition",
        access: {
            permissions: { read: none() },
        },
        traits: [shareable({ isPublic: true })],
    });

    // derive the roles' relations
    expect(Object.keys(shared.policy.definition.relations).toSorted()).toEqual(["owner", "scope"]);
});
