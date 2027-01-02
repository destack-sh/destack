import { EVERY_SCOPE } from "../method/kind.ts";
import { relationship } from "../access/relationship.ts";
import { TaskGroup } from "@destack/environment";
import { Health } from "./health.ts";
import { worldTelemetry } from "../test/world.ts";
import {
    testSimulation,
    serversOf,
    subjectContext,
    testEvents,
    testIdentity,
    testBlobs,
} from "../test/index.ts";
import {
    accessRelationship,
    Authorization,
    CONTAINED,
    Role,
    none,
    principal,
    universe,
    through,
    AccessContext,
    Caller,
    type GrantPermission,
    relation,
    union,
    WILDCARD,
} from "@destack/access";
import { asc, defineDatabase, type LogPosition, TABLE, Table, eq } from "@destack/db";
import { ControlLoop, ReadSet, type Snapshot } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { Package, definePackage } from "@destack/object";
import { testCallKey } from "@destack/object/test";
import { canonicalize, Identifier, nth, present, schema, Uuid } from "@destack/schema";
import {
    Scope,
    type Subscription,
    ReplicaSet,
    RequestId,
    Subject,
    replica,
    replicaKey,
    replicaSubscription,
    replicaScope,
    replicaTables,
    type Page,
    type ReplicaTables,
} from "@destack/sync";
import type { Failure } from "@destack/error";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import {
    defineObject,
    field,
    shapeFollower,
    revision,
    grant,
    DURABLE_PUBLICATION,
    Shape,
    type CallableName,
    type MethodOutput,
    type ObjectQueryInput,
} from "../index.ts";
import { defineServer, ObjectStore } from "./index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import type { Simulation } from "@destack/environment/simulation";
import { tablesOf } from "../stack/db.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { TestRemote } from "../test/publisher.ts";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { users, userContext } from "../../tests/fixture/user.ts";
import { TestAccess } from "@destack/access/test";
import { PackageVersion } from "@destack/package";
import { RequestContext } from "@destack/object/server";
import { ResourceContext } from "@destack/resource/context";
import { spaceId } from "../../tests/fixture/device.ts";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { call } from "@orpc/server";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import type { Environment } from "@destack/environment";
import {
    remark,
    folder,
    objectDatabase,
    task,
    taskVersion,
    team,
} from "../../tests/fixture/schema.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { testLocal } from "../test/server.ts";
import { TestObjectStore } from "../test/index.ts";

/** How long a test waits for a replica: 5 s, far above its milliseconds. */
const REPLICA_MILLISECONDS = 5000;

/** How long an acquired key stays followed in these tests: ten minutes. */
const TTL_MINUTES = 10;

/** The space of the store following the cards on demand. */
const followerId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000032");

/** Cards of a space, read by anyone the space allows. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    fields: { title: field.string() },
    access: {
        permissions: { read: through("scope", "read"), write: none() },
    },
});

/** A machine of a space, whose row stands for it as a caller. */
const machine = defineObject({
    name: "machine",
    plural: "machines",
    title: t`${plural(argument("count"), { one: "machine", other: "machines" })}`,
    scope: space,
    fields: {},
    access: {
        represents: principal.machine,
        permissions: { read: through("scope", "read"), write: none() },
    },
});

/** The follower's database: its tables, the replicated cards and the callers' rows. */
const followerDatabase = defineDatabase({
    name: "main",
    ...tablesOf({ packages: [], follows: [card, machine], tables: [] }),
});

/** Serve the cards at home and a follower acquiring them by title on a clock the test moves. */
async function openStores(): Promise<{
    readonly follower: ObjectStore;
    readonly simulation: Simulation;
    readonly titles: () => Promise<readonly string[]>;
    readonly shapes: () => Promise<readonly string[]>;
    readonly machineId: Identifier<"machine">;
}> {
    // run in a world of its own, at a fixed time
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 16) });
    const world = simulation.environment("test");

    // create three cards at home in a public space
    const homeDatabase = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { card, machine }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const followerTest = await TestDatabase.create(followerDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([homeDatabase.close(), followerTest.close()]);
    });
    await openSpace(homeDatabase.database, world, spaceId);
    for (const title of ["Milk", "Bread", "Eggs"]) {
        await homeDatabase.database.transaction(
            async (transaction) =>
                await transaction.insert(card.table).values({
                    id: Identifier.create("card", world),
                    scope: spaceId,
                    title,
                    createdAt: 1,
                    updatedAt: 1,
                }),
        );
    }
    const machineId = Identifier.create("machine", world);
    await homeDatabase.database.transaction(
        async (transaction) =>
            await transaction.insert(machine.table).values({
                id: machineId,
                scope: spaceId,
                createdAt: 1,
                updatedAt: 1,
            }),
    );
    const home = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([card, machine]),
        callKey: testCallKey,
        events: await testEvents(homeDatabase.database, world),
        origin: { package: card.package },
    });

    // follow the cards by title from the home as the follower's space, and run its replicas
    const decided = { subject: spacePrincipal(followerId), parent: Scope.universe.id };
    const publisher = TestRemote.of({
        request: (asked: Subscription) => home.source.request(asked),
        stream: (asked: Subscription, signal: AbortSignal) =>
            home.source.replicate(asked, asked.after, decided, signal),
    });
    const follower = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(followerId),
        servers: [
            testLocal(
                defineServer(Package.of(card.package, {}), {
                    follows: [card, machine],
                }),
            ),
        ],
        blobs: testBlobs(followerTest.database, world),
        origin: { package: card.package },
        publisher: () => publisher,
        remote: publisher,
    });
    const loop = new ControlLoop(followerTest.database, [follower.syncing()]);
    const loops = new TaskGroup();
    loops.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        await loops.close();
        expect(worldTelemetry(follower.environment).exceptions()).toEqual([]);
    });

    // read the replicated titles and the followed shapes
    const titles = async () =>
        (
            await followerTest.database
                .select({ title: card.table.title })
                .from(card.table)
                .orderBy(asc(card.table.title))
        ).map((row) => row.title);
    const shapes = async () =>
        (
            await followerTest.database
                .select({ queries: shapeFollower.queries })
                .from(shapeFollower)
                .orderBy(asc(shapeFollower.queries))
        ).map((row) => row.queries);

    return { follower, simulation, titles, shapes, machineId };
}

test("acquire shapes for a time", async () => {
    const { follower, simulation, titles, shapes } = await openStores();
    const { clock } = simulation;
    const signal = () => clock.timeout(REPLICA_MILLISECONDS);

    // acquire one title, then a second, replicating only their cards
    await follower.acquire(
        { scope: spaceId, queries: [card.query({ where: { title: "Milk" } })] },
        { minutes: TTL_MINUTES },
        signal(),
    );
    const milk = await titles();
    await follower.acquire(
        { scope: spaceId, queries: [card.query({ where: { title: "Bread" } })] },
        { minutes: TTL_MINUTES },
        signal(),
    );
    const both = await titles();

    // leave a shape acquired again within half its time unchanged
    const expiry = async () =>
        (await follower.database.select({ expiresAt: shapeFollower.expiresAt }).from(shapeFollower))
            .flatMap((row) => (row.expiresAt === null ? [] : [row.expiresAt]))
            .toSorted((left, right) => left - right);
    const before = await expiry();
    await simulation.jump(clock.now() + 60_000);
    await follower.acquire(
        { scope: spaceId, queries: [card.query({ where: { title: "Milk" } })] },
        { minutes: TTL_MINUTES },
        signal(),
    );
    const renewedEarly = await expiry();

    // renew a shape acquired again past half its time
    await simulation.jump(clock.now() + (TTL_MINUTES / 2) * 60_000);
    await follower.acquire(
        { scope: spaceId, queries: [card.query({ where: { title: "Milk" } })] },
        { minutes: TTL_MINUTES },
        signal(),
    );
    const renewed = (await expiry()).map((at) => at - clock.now());

    // let both lapse, dropping them and their cards, then acquire a third title
    await simulation.jump(clock.now() + TTL_MINUTES * 60_000);
    await follower.database.log.waitUntil(async () => (await titles()).length === 0, signal());
    const lapsed = { shapes: await shapes(), titles: await titles() };
    await follower.acquire(
        { scope: spaceId, queries: [card.query({ where: { title: "Eggs" } })] },
        { minutes: TTL_MINUTES },
        signal(),
    );
    await follower.database.log.waitUntil(async () => (await titles()).length === 1, signal());

    // expect the replica to have exactly the shapes followed at each step
    expect({
        milk,
        both,
        isUnchanged: renewedEarly.join() === before.join(),
        renewed,
        lapsed,
        shapes: await shapes(),
        titles: await titles(),
    }).toEqual({
        milk: ["Milk"],
        both: ["Bread", "Milk"],
        isUnchanged: true,
        renewed: [(TTL_MINUTES - 6) * 60_000, TTL_MINUTES * 60_000],
        lapsed: { shapes: [], titles: [] },
        shapes: [canonicalize([card.query({ where: { title: "Eggs" } })])],
        titles: ["Eggs"],
    });
});

test("follow calling machines on demand", async () => {
    const { follower, shapes, machineId } = await openStores();
    const world = follower.environment;
    const caller = principal.machine.reference(spaceId, machineId);
    const user = principal.user.reference(Scope.universe.id, Identifier.create("user", world));

    // know the machine's space, as a replica of its chain does
    await openSpace(follower.database, world, spaceId);

    // enter as a user and as the machine, reading the scopes the machine's row places it inside
    const before = await follower.source.within(caller, follower.database.snapshot());
    await follower.enter(
        subjectContext(user, undefined, { environment: world }),
        followerId,
        false,
    );
    const afterUser = await shapes();
    await follower.enter(
        subjectContext(caller, undefined, { environment: world }),
        followerId,
        false,
    );
    const after = await follower.source.within(caller, follower.database.snapshot());

    // expect the machine's row inside its space
    expect({ before, afterUser, shapes: await shapes(), after }).toEqual({
        before: [],
        afterUser: [],
        shapes: [canonicalize([machine.query({ scope: EVERY_SCOPE, where: { id: machineId } })])],
        after: [{ ...space.reference(Scope.universe.id, spaceId), relation: CONTAINED }],
    });
});

/** Serve the machines of two spaces, with the identifier of one to enroll. */
async function openMachines() {
    // create the machines' tables
    const world = testSimulation().environment("test");
    const { tables } = tablesOf({
        packages: [objectPackage, { objects: { machine }, tables: [] }],
        follows: [],
        tables: [],
    });
    const storage = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());

    // serve them in both spaces
    const { database } = storage;
    await openSpace(database, world, spaceId);
    await openSpace(database, world, followerId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([machine]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: machine.package },
    });

    return { store, database, id: Identifier.create("machine", world) };
}

test("read only the scope of a calling machine", async () => {
    const { store, database, id } = await openMachines();

    // report whether a write changes what the scopes above the machine were read from
    const { table } = machine;
    const isTouched = async (write: Parameters<typeof database.transaction>[0]) => {
        const position = await database.log.position();
        const reads = new ReadSet();
        const view = database.log.at(position).recording(reads);
        await store.source.within(principal.machine.reference(spaceId, id), view);
        await database.transaction(write);
        const head = await database.log.position();
        const changes = await database.log.range(
            { tables: [table], after: position.sequence },
            head.sequence,
        );

        return changes.some((change) => reads.touches(change));
    };

    // enroll the machine, update it, move it to the other space and delete it
    const times = { createdAt: 1, updatedAt: 1 };
    const isMachine = eq(table.id, id);
    const enrolled = await isTouched(
        async (transaction) =>
            await transaction.insert(table).values({ id, scope: spaceId, ...times }),
    );
    const updated = await isTouched(
        async (transaction) =>
            await transaction.update(table).set({ updatedAt: 2 }).where(isMachine),
    );
    const moved = await isTouched(
        async (transaction) =>
            await transaction.update(table).set({ scope: followerId }).where(isMachine),
    );
    const deleted = await isTouched(
        async (transaction) => await transaction.delete(table).where(isMachine),
    );

    // expect every write but the update to change it
    expect({ enrolled, updated, moved, deleted }).toEqual({
        enrolled: true,
        updated: false,
        moved: true,
        deleted: true,
    });
});

test("suspend the access of a machine that was updated", async () => {
    // serve a machine in its space
    const { store, database, id } = await openMachines();
    const { table } = machine;
    const times = { createdAt: 1, updatedAt: 1 };
    await database.transaction(
        async (transaction) =>
            await transaction.insert(table).values({ id, scope: spaceId, ...times }),
    );

    // resolve the machine in its space at the head
    const caller = principal.machine.reference(spaceId, id);
    const { environment } = store;
    const context = subjectContext(caller, undefined, { environment }).access(spaceId);
    const resolve = async () => {
        const view = database.log.at(await database.log.position());
        const within = async (snapshot: Snapshot) => await store.source.within(caller, snapshot);
        const access = await store.authorizer.resolve(view, spaceId, context, { within });

        return { inside: access.context.placement, isSuspended: access.isSuspended };
    };

    // resolve it again after an update, and after its space is suspended
    const enrolled = await resolve();
    await database.transaction(
        async (transaction) =>
            await transaction.update(table).set({ updatedAt: 2 }).where(eq(table.id, id)),
    );
    const updated = await resolve();
    await database.commit((transaction) => Scope.change(transaction, spaceId, { suspendedAt: 1 }));
    const suspended = await resolve();

    // expect the machine in its space each time, suspended at last
    const inside = [{ ...space.reference(Scope.universe.id, spaceId), relation: CONTAINED }];
    expect([enrolled, updated, suspended]).toEqual([
        { inside, isSuspended: false },
        { inside, isSuspended: false },
        { inside, isSuspended: true },
    ]);
});

/** A mention of a person in a space, readable by that person wherever a replica has it. */
const mention = defineObject(
    {
        name: "mention",
        plural: "mentions",
        title: t`${plural(argument("count"), { one: "mention", other: "mentions" })}`,
        scope: space,
        fields: { recipient: field.subject(), text: field.string() },
        access: {
            relations: { recipient: { subjects: [principal.user] } },
            permissions: { read: relation("recipient"), create: none() },
            reserved: ["read"],
        },
    },
    (method) => ({
        create: method.create({
            fields: ["recipient", "text"],
        }),
    }),
);

/** People, whose home space follows their replicas on their behalf. */
const person = defineObject({
    name: "user",
    plural: "users",
    title: t`${plural(argument("count"), { one: "user", other: "users" })}`,
    scope: "universe",
    fields: {},
    access: {
        represents: principal.user,
        relations: { home: { subjects: [principal.space] } },
        permissions: { follow: relation("home") },
    },
});

/** Build the identifiers of some mentions of a series. */
function mentionIds(series: number, count: number) {
    return Array.from({ length: count }, (_, index) => {
        const digits = (series * 1000 + index).toString().padStart(12, "0");

        return schema.identifier("mention").parse(`mention-01996ab0-0000-7000-8000-${digits}`);
    });
}

/** Open a store serving a space's mentions. */
async function openMentions(world: Environment) {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    return { store };
}

test("refuse lapsed follows", async () => {
    // serve a space's mentions on a simulated clock
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const { clock } = simulation;
    const world = simulation.environment("test");
    const { store } = await openMentions(world);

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
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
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

test("follow equal conditions once", async () => {
    // build the replica of three queries, two of one condition
    const world = testSimulation({ start: Date.UTC(2026, 9, 1) }).environment("test");
    const { store } = await openMentions(world);
    const ids = mentionIds(0, 2);
    const queries = {
        first: mention.query({ where: { id: nth(ids, 0) }, orderBy: { id: "asc" } }),
        last: mention.query({ where: { id: nth(ids, 0) }, orderBy: { id: "desc" }, limit: 1 }),
        other: mention.query({ where: { id: nth(ids, 1) } }),
    };
    const { where } = store.source.buildReplica(
        store.source.durablePublication.subscription({
            name: "objects",
            scope: spaceId,
            target: spaceId,
            parameters: { queries },
        }),
    );

    expect(where.get(mention.table)).toEqual([{ id: nth(ids, 0) }, { id: nth(ids, 1) }]);
});

test("refuse replicaOf when a subscription omits the object as a root", async () => {
    // build a subscription that queries notes alone, not notebooks
    const { note, notebook, scope, store } = await openChained();
    const subscription = store.source.durablePublication.subscription({
        name: "objects",
        scope: scope.id,
        target: scope.id,
        parameters: { queries: { notes: note.query({}) } },
    });
    const built = store.source.buildReplica(subscription);

    // note is a root of the subscription, while notebook is not
    expect(store.source.replicaOf(subscription, note, built)).toBe(built);
    expect(store.source.replicaOf(subscription, notebook, built)).toBeUndefined();
});

test("refuse follows during a drain", async () => {
    // serve a space's mentions
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // drain the server, then follow as alice
    const alice = principal.user.reference("universe", users.alice);
    const health = new Health("space", world.telemetry);
    health.set("draining", "it drains its spaces");
    const draining = new AbortController();
    draining.abort(health.refusal());
    const context = subjectContext(alice, spaceId, {
        drain: draining.signal,
        environment: world,
    });
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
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
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        "server 'space' is unavailable: draining: it drains its spaces",
    ]);
});

test.for([
    { name: "alice", owner: "alice", granted: undefined, isSent: true },
    { name: "a token granted the home", owner: "alice", granted: "home", isSent: true },
    { name: "a token granted another mention", owner: "alice", granted: "another", isSent: false },
    { name: "alice from bob's replica", owner: "bob", granted: undefined, isSent: false },
    {
        name: "a token from alice's and bob's replicas",
        owner: "both",
        granted: "home",
        isSent: true,
    },
] as const)("follow mentions as replicas as $name", async ({ owner, granted, isSent }) => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });
    const alice = principal.user.reference("universe", users.alice);
    const bob = principal.user.reference("universe", users.bob);
    const token = principal.client.reference(Scope.universe.id, "client-alice");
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
    const [bobs] = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(other)), world.clock.now()),
        {
            id: RequestId.create(world),
            calls: [mention.call("create", { spaceId: other, recipient: bob, text: "@bob" })],
        },
    );
    const forBob = schema.looseObject({ id: schema.string() }).parse(bobs).id;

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

        return items.map((item) => item.id).toSorted();
    };
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { mentions: mention.query() } },
            }),
            revision: FOLLOWER_REVISION,
        },
        granted === undefined
            ? subjectContext(alice, spaceId, { environment: world, signal: following.signal })
            : subjectContext(alice, spaceId, {
                  environment: world,
                  signal: following.signal,
                  actors: [token],
                  grants: [
                      await new TestAccess(database, world).replicateGrant(
                          alice,
                          token,
                          [
                              {
                                  permission: mention.permission("read"),
                                  scope: spaceId,
                                  ...(granted === "another"
                                      ? { objectId: Identifier.create("mention", world) }
                                      : {}),
                              },
                          ],
                          world.clock.now(),
                      ),
                  ],
              }),
    );
    const first = await pages.next();
    const before = await listed();
    const table = mention.table[TABLE].sqlName;
    // store a mention of the other space in a replica decided for a subject
    const replicate = async (name: string, subject: Subject, key: string) =>
        await database.transaction(async (replicating) => {
            await replicating
                .insert(replica)
                .values(
                    Table.completeRow(
                        replica,
                        Table.values(replica, { name, scope: other, tables: [table] }),
                    ),
                );
            await replicating.insert(replicaScope).values(
                Table.completeRow(
                    replicaScope,
                    Table.values(replicaScope, {
                        name,
                        scope: other,
                        table,
                        living: other,
                    }),
                ),
            );
            await replicating.insert(replicaSubscription).values(
                ReplicaSet.subscriptionColumns(
                    { name, scope: other },
                    {
                        name,
                        publication: DURABLE_PUBLICATION,
                        scope: other,
                        target: spaceId,
                        subject,
                        parameters: {},
                    },
                    "caller",
                    "pull",
                ),
            );
            await replicating.insert(replicaKey).values(
                Table.completeRow(
                    replicaKey,
                    Table.values(replicaKey, {
                        name,
                        scope: other,
                        table,
                        key: JSON.stringify([table, key]),
                        concealed: [],
                    }),
                ),
            );
        });

    // store the mention for alice or bob, and bob's own for him beside it
    if (owner === "alice" || owner === "both") {
        await replicate("mentions", alice, id);
    }
    if (owner === "bob") {
        await replicate("mentions", bob, id);
    }
    if (owner === "both") {
        await replicate("mentions-bob", bob, forBob);
    }

    // mark the end of the replica's pages with a mention in the home
    const [marked] = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
        {
            id: RequestId.create(world),
            calls: [mention.call("create", { spaceId, recipient: alice, text: "mark" })],
        },
    );
    const mark = schema.looseObject({ id: schema.string() }).parse(marked).id;

    // send the follower alice's replica with the mention in it, else reach the mark
    const followed = async () => {
        const changes: unknown[][] = [];
        let replicas: readonly ReplicaTables[] = [];
        let scopes: readonly string[] = [];
        for await (const page of pages) {
            // collect the replicated rows of the page
            replicas = page.replicas ?? replicas;
            scopes = page.scopes ?? scopes;
            const rows = page.changes.filter((change) => change.table === table);
            const elsewhere = rows.filter((change) => change.row["scope"] !== spaceId);
            changes.push(
                ...elsewhere.map((change) => [
                    change.operation,
                    change.row["id"],
                    change.row["scope"],
                ]),
            );

            // end at the mention with the replicas, or at the mark without one to send
            const isReplicated = replicas.length > 0 && (!isSent || changes.length > 0);
            if (isReplicated || (!isSent && elsewhere.length < rows.length)) {
                return { changes, replicas, scopes };
            }
        }

        return { changes, replicas, scopes };
    };
    const sent = isSent ? [["insert", id, other]] : [];
    const replicas = owner === "bob" ? [] : [{ scope: other, tables: [table] }];
    expect([
        first.done,
        first.done === true ? undefined : first.value.replicas,
        before,
        await listed(),
        await followed(),
    ]).toEqual([
        false,
        [],
        [],
        owner === "bob" ? [mark] : [id, mark].toSorted(),
        // send the chain apart from the replicas of other scopes
        { changes: sent, replicas, scopes: [spaceId, Scope.universe.id] },
    ]);
});

test("refuse anonymous and foreign followers", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, person]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow alice's mentions without a credential, then as another space
    const alice = principal.user.reference("universe", Identifier.create("user", world));
    const subscription = Shape.subscription(
        [{ scope: spaceId, queries: [mention.query({})], subject: alice }],
        [mention],
        { target: spaceId },
    );
    const first = (context: RequestContext) =>
        store.source.relay({ ...subscription, revision: FOLLOWER_REVISION }, context).next();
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
            "FOLLOWER_DENIED",
            `follower as '${alice.id}' is forbidden: '${strangerId}' lacks a grant to follow as '${alice.id}'`,
        ],
    ]);
});

test("refuse malformed chains", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the space's chain as the space itself with parameters listing no scopes
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: `chain/${spaceId}`,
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

test("end streams on newly served types", async () => {
    // store a space's mentions and memos, serving the mentions alone
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const { clock } = simulation;
    const world = simulation.environment("test");
    const memo = defineObject(
        {
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: space,
            fields: { text: field.string() },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({ create: method.create({ fields: ["text"] }) }),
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the space's memos as alice, which the store answers with none
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: DURABLE_PUBLICATION,
            publication: store.source.durablePublication.name,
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

test("resume and extend a relay", async () => {
    // serve a space's cards
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { card }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([card]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: card.package },
    });
    const alice = principal.user.reference("universe", users.alice);
    const one = schema.jsonObject().parse({
        queries: { first: card.query({ where: { title: "One" } }) },
    });
    const two = schema.jsonObject().parse({
        queries: {
            first: card.query({ where: { title: "One" } }),
            second: card.query({ where: { title: "Two" } }),
        },
    });
    const base = {
        name: DURABLE_PUBLICATION,
        publication: store.source.durablePublication.name,
        scope: spaceId,
        target: spaceId,
        revision: FOLLOWER_REVISION,
    };

    // open the first relay
    const openRelay = async (subscription: Subscription): Promise<Page> => {
        const controller = new AbortController();
        const pages = store.source.relay(
            subscription,
            subjectContext(alice, spaceId, { signal: controller.signal, environment: world }),
        );
        let completed: Page | undefined;
        for await (const page of pages) {
            if (page.complete) {
                completed = page;
                controller.abort();
            }
        }

        return present(completed, "completed relay page");
    };
    const { position: after, access } = await openRelay({ ...base, parameters: one });

    // reopen with the same queries
    let logs = simulation.telemetry.logs.length;
    await openRelay({
        ...base,
        parameters: one,
        previous: one,
        after,
        ...(access === undefined ? {} : { access }),
    });
    const resumed = simulation.telemetry.logs
        .slice(logs)
        .find((record) => record.attributes["destack.stream.opening"] !== undefined);
    expect({
        opening: resumed?.attributes["destack.stream.opening"],
        hydrated: resumed?.attributes["destack.stream.hydrated"],
    }).toEqual({ opening: "resume", hydrated: 0 });

    // reopen with an added query
    logs = simulation.telemetry.logs.length;
    await openRelay({
        ...base,
        parameters: two,
        previous: one,
        after,
        ...(access === undefined ? {} : { access }),
    });
    const extended = simulation.telemetry.logs
        .slice(logs)
        .find((record) => record.attributes["destack.stream.opening"] !== undefined);
    expect({
        opening: extended?.attributes["destack.stream.opening"],
        hydrated: extended?.attributes["destack.stream.hydrated"],
    }).toEqual({ opening: "extend", hydrated: 1 });
});

test("end streams on types no longer served", async () => {
    // store a space's mentions and memos, serving both
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const { clock } = simulation;
    const world = simulation.environment("test");
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { text: field.string() },
        access: { permissions: { read: through("scope", "read"), write: none() } },
    });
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, memo]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the space's memos as alice
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: DURABLE_PUBLICATION,
            publication: store.source.durablePublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: schema.jsonObject().parse({ queries: { memos: memo.query({}) } }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
    );
    const first = await pages.next();

    // stop serving the memos
    store.apply(serversOf([mention]), []);
    await simulation.jump(clock.now() + 60_000);
    const rest = await Array.fromAsync(pages);

    // expect the stream ended
    expect([first.done === false && first.value.complete, rest]).toEqual([true, []]);
});

test("keep a stream through a newly served type", async () => {
    // store a space's mentions and memos, serving them, with jots stored nowhere yet
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const world = simulation.environment("test");
    const readable = { permissions: { read: through("scope", "read"), write: none() } };
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { text: field.string() },
        access: readable,
    });
    const jot = defineObject({
        name: "jot",
        plural: "jots",
        title: t`${plural(argument("count"), { one: "jot", other: "jots" })}`,
        scope: space,
        fields: { text: field.string() },
        access: readable,
    });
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, memo]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });
    const write = async (id: string) =>
        await database.transaction(
            async (transaction) =>
                await transaction.insert(memo.table).values(
                    Table.completeRow(
                        memo.table,
                        Table.values(memo.table, {
                            id,
                            scope: spaceId,
                            text: id,
                            createdAt: world.clock.now(),
                            updatedAt: world.clock.now(),
                        }),
                    ),
                ),
        );

    // follow the space's memos as alice
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: DURABLE_PUBLICATION,
            publication: store.source.durablePublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: schema.jsonObject().parse({ queries: { memos: memo.query({}) } }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
    );
    await pages.next();

    // serve the jots beside, then write a memo and read it on the stream
    store.apply(serversOf([mention, memo, jot]), []);
    await write("memo-01996ab0-0000-7000-8000-000000000001");
    const next = await pages.next();

    // keep the stream, sending the new memo
    expect(next.done === false && next.value.changes.length).toEqual(1);
});

test("keep a partial stream when an unrelated type arrives", async () => {
    // store memos while absent and jot are not yet served
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const world = simulation.environment("test");
    const readable = { permissions: { read: through("scope", "read"), write: none() } };
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { text: field.string() },
        access: readable,
    });
    const absent = defineObject({
        name: "absent",
        plural: "absents",
        title: t`${plural(argument("count"), { one: "absent", other: "absents" })}`,
        scope: space,
        fields: { text: field.string() },
        access: readable,
    });
    const jot = defineObject({
        name: "jot",
        plural: "jots",
        title: t`${plural(argument("count"), { one: "jot", other: "jots" })}`,
        scope: space,
        fields: { text: field.string() },
        access: readable,
    });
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, memo]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow memos and the missing absent type
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: DURABLE_PUBLICATION,
            publication: store.source.durablePublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: schema.jsonObject().parse({
                queries: { memos: memo.query({}), absents: absent.query({}) },
            }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
    );
    await pages.next();

    // serve the unrelated jot type, then write a memo and expect the stream to stay open
    store.apply(serversOf([mention, memo, jot]), []);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(memo.table).values(
                Table.completeRow(
                    memo.table,
                    Table.values(memo.table, {
                        id: "memo-01996ab0-0000-7000-8000-000000000002",
                        scope: spaceId,
                        text: "kept",
                        createdAt: world.clock.now(),
                        updatedAt: world.clock.now(),
                    }),
                ),
            ),
    );
    const next = await pages.next();

    expect(next.done === false && next.value.changes.length).toEqual(1);
});

test("end a stream when a followed type is served anew", async () => {
    // store memos
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const world = simulation.environment("test");
    const readable = { permissions: { read: through("scope", "read"), write: none() } };
    const define = () =>
        defineObject({
            name: "memo",
            plural: "memos",
            title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
            scope: space,
            fields: { text: field.string() },
            access: readable,
        });
    const memo = define();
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, memo]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the memos
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const follow = (after?: LogPosition) =>
        store.source.relay(
            {
                name: DURABLE_PUBLICATION,
                publication: store.source.durablePublication.name,
                scope: spaceId,
                target: spaceId,
                parameters: schema.jsonObject().parse({
                    queries: { memos: memo.query({}) },
                }),
                revision: FOLLOWER_REVISION,
                ...(after === undefined ? {} : { after }),
            },
            subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
        );
    const pages = follow();
    await pages.next();
    const opened = await database.log.position();

    // write a memo, serve its type anew, then write another before the stream reads either
    const write = async (table: typeof memo.table, digit: number) =>
        await database.transaction(
            async (transaction) =>
                await transaction.insert(table).values(
                    Table.completeRow(
                        table,
                        Table.values(table, {
                            id: `memo-01996ab0-0000-7000-8000-00000000000${digit}`,
                            scope: spaceId,
                            text: "new",
                            createdAt: world.clock.now(),
                            updatedAt: world.clock.now(),
                        }),
                    ),
                ),
        );
    await write(memo.table, 2);
    const anew = define();
    store.apply(serversOf([mention, anew]), []);
    await write(anew.table, 3);

    // expect the stream to end before the memos, and one from its position to bring both
    const ended = await pages.next();
    const resumed = await follow(opened).next();
    expect({
        ended,
        resumed: resumed.done === true ? [] : resumed.value.changes.map(({ row }) => row["id"]),
    }).toEqual({
        ended: { done: true, value: undefined },
        resumed: [
            "memo-01996ab0-0000-7000-8000-000000000002",
            "memo-01996ab0-0000-7000-8000-000000000003",
        ],
    });
});

test("end a stream when a new type contributes an access rule to a followed type", async () => {
    // open a stream over a target type with an open relation before any contributor arrives
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const world = simulation.environment("test");
    const target = defineObject({
        name: "target",
        plural: "targets",
        title: t`${plural(argument("count"), { one: "target", other: "targets" })}`,
        scope: space,
        fields: { text: field.string() },
        access: {
            relations: { parent: { subjects: [], open: true } },
            permissions: {
                read: union(through("scope", "read"), through("parent", "read")),
                write: none(),
            },
        },
    });
    const contributor = defineObject({
        name: "contributor",
        plural: "contributors",
        title: t`${plural(argument("count"), { one: "contributor", other: "contributors" })}`,
        scope: space,
        fields: { text: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: none() },
            contributes: [
                {
                    object: () => target,
                    relation: "parent",
                },
            ],
        },
    });
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { mention, target }, tables: [] }],
            follows: [],
            tables: [...replicaTables],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention, target]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow target as alice
    const alice = principal.user.reference("universe", users.alice);
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const pages = store.source.relay(
        {
            name: DURABLE_PUBLICATION,
            publication: store.source.durablePublication.name,
            scope: spaceId,
            target: spaceId,
            parameters: schema.jsonObject().parse({ queries: { targets: target.query({}) } }),
            revision: FOLLOWER_REVISION,
        },
        subjectContext(alice, spaceId, { signal: following.signal, environment: world }),
    );
    await pages.next();

    // serve the contributor that adds a permission term to target and expect the stream to end
    store.apply(serversOf([mention, target, contributor]), []);
    const ended = await pages.next();

    expect(ended.done).toBe(true);
});

test("refuse replicated calls without a home", async () => {
    // store a realm's row as a replica of a home it has no route to
    const world = testSimulation().environment("test");
    const { store, realm, realmId, owner } = await openRealms(world);

    // refuse the realm's query and renaming it, both of which only its home answers
    const caller = subjectContext(owner, realmId, { environment: world }).access();
    expect({
        described: await refusal(store.query(caller, realm.call("describe", { id: realmId }))),
        renamed: await refusal(
            store.mutate(caller, {
                id: RequestId.create(world),
                calls: [realm.call("rename", { id: realmId, title: "Globe" })],
            }),
        ),
    }).toEqual({
        described: [
            "BAD_REQUEST",
            "HOME_HANDLER_REQUIRED",
            "handler of 'realm.describe' at the rows' home is required",
        ],
        renamed: [
            "PRECONDITION_FAILED",
            "REPLICA_BLOCKED",
            "cannot change 'realm' rows: replicas here, so send changes to their home",
        ],
    });
});

test("forward replicated changes home", async () => {
    // store a realm's row as a replica of a home it reaches, which records the pushes and refuses them
    const world = testSimulation().environment("test");
    const refused = {
        code: "FORBIDDEN" as const,
        reason: "PERMISSION_DENIED",
        domain: "@destack/access",
        message:
            "permission 'node.write' is forbidden: user 'universe/user-1' cannot write node 'space-1/node-1'",
    };
    const { home, pushed } = refusingHome(refused);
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

test("forward a change that no handler here runs home", async () => {
    // serve the realms beside their replica, as a machine does for its controllers
    const world = testSimulation().environment("test");
    const refused = {
        code: "FORBIDDEN" as const,
        reason: "PERMISSION_DENIED",
        domain: "@destack/access",
        message: "permission 'realm.write' is forbidden",
    };
    const { home, pushed } = refusingHome(refused);
    const { store, realm, realmId, owner } = await openRealms(world, home, "realms");

    // archive the realm, which its home answers
    const caller = subjectContext(owner, realmId, { environment: world }).access();
    const archived = await refusal(
        store.mutate(caller, {
            id: RequestId.create(world),
            calls: [realm.call("archive", { id: realmId })],
        }),
    );
    expect([pushed, archived]).toEqual([
        [[Scope.universe.id, ["archive"]]],
        ["FORBIDDEN", "PERMISSION_DENIED", "permission 'realm.write' is forbidden"],
    ]);
});

test("filter replicated rows by permission", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store two loans alice reads, the first one hers to use
    const loan = defineObject(
        {
            name: "loan",
            plural: "loans",
            title: t`${plural(argument("count"), { one: "loan", other: "loans" })}`,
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
                    create: none(),
                    write: none(),
                },
                reserved: ["use"],
            },
        },
        (method) => ({
            create: method.create({
                fields: ["reader", "consumer", "title"],
            }),
            update: method.update({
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([loan]),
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
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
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

    // follow loans under a permission the type lacks
    const undeclared = await store.source
        .relay(
            {
                ...store.source.durablePublication.subscription({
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
        .next();
    const { parameters = {}, changes = [] } = undeclared.done === true ? {} : undeclared.value;

    // expect the loan alice may use, its removal, and a refusal of the undeclared query alone
    expect({ listed, first, second, undeclared: { parameters, changes } }).toEqual({
        listed: { read: [lent.id, read.id].toSorted(), used: [lent.id] },
        first: [["insert", lent.id]],
        second: [["delete", lent.id]],
        undeclared: {
            parameters: {
                queries: {
                    loans: { object: "loan", package: loan.package.id, permission: "lend" },
                },
                refusals: {
                    loans: {
                        code: "BAD_REQUEST",
                        domain: "@destack/object",
                        message: "permission 'lend' is invalid: unknown to object loan",
                        reason: "PERMISSION_INVALID",
                    },
                },
            },
            changes: [],
        },
    });
});

test("answer uninstalled follows empty", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow a type of a package the space does not install, as alice
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const alice = principal.user.reference("universe", users.alice);
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
                name: "activity",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { activity: revision.query() } },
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

test("answer follows of a missing type once its package's installation starts", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([mention]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: mention.package },
    });

    // follow the grants in the space as the space
    const following = new AbortController();
    onTestFinished(() => following.abort());
    const follow = () =>
        store.source
            .relay(
                {
                    ...store.source.durablePublication.subscription({
                        name: spaceId,
                        scope: spaceId,
                        target: spaceId,
                        parameters: { queries: { grants: grant.query({ scope: EVERY_SCOPE }) } },
                    }),
                    revision: FOLLOWER_REVISION,
                },
                subjectContext(spacePrincipal(spaceId), spaceId, {
                    environment: world,
                    signal: following.signal,
                }),
            )
            .next();

    // refuse it while an installation that may have the type starts
    const installation = schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000404");
    store.setPending(new Map([[installation, grant.package.id]]));
    const starting = await refusal(follow());

    // answer it as complete and empty while another package's installation starts
    store.setPending(new Map([[installation, principal.user.package.id]]));
    const first = await follow();

    expect([
        starting,
        first.done === true ? "ended" : [first.value.complete, first.value.changes.length],
    ]).toEqual([
        [
            "SERVICE_UNAVAILABLE",
            "SERVER_UNAVAILABLE",
            `server '${grant.package.id}' is unavailable: the store does not serve its grant until '${installation}' start`,
        ],
        [true, 0],
    ]);
});

test("forward strangers' pushes", async () => {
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
            isQueued: true,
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

test("refuse read-only pushes", async () => {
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
                isQueued: true,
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

test("refuse a publication and a broadcast by a credential that reads alone", async () => {
    // serve the universe's own rows, with a space below it
    const simulation = testSimulation({ start: Date.UTC(2026, 9, 1) });
    const publisher = spacePrincipal(spaceId);
    const objects = await TestObjectStore.open({
        packages: [objectPackage],
        scope: Scope.universe,
        scopes: [publisher],
        simulation,
        node: "universe",
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());

    // publish the space's rows and send an event about the space, reading alone or not
    const { apply, broadcast } = objects.store.procedures();
    const send = async (access?: "read") => {
        const context = subjectContext(publisher, Scope.universe.id, {
            environment: objects.environment,
            ...(access === undefined ? {} : { access }),
        });
        const subscription = {
            name: DURABLE_PUBLICATION,
            publication: DURABLE_PUBLICATION,
            scope: spaceId,
            target: Scope.universe.id,
            parameters: { queries: {} },
            revision: FOLLOWER_REVISION,
        };
        const { scope, ...object } = publisher;
        const event = { reaction: "wave" };

        return {
            published: await refusal(call(apply, { subscription, pages: [] }, { context })),
            sent: await refusal(call(broadcast, { scope, object, event }, { context })),
        };
    };

    // expect both refused to the credential reading alone
    const refused = [
        "FORBIDDEN",
        "WRITE_DENIED",
        `write to scope '${Scope.universe.id}' is forbidden: the caller's credential reads alone`,
    ];
    expect({ reading: await send("read"), writing: await send() }).toEqual({
        reading: { published: refused, sent: refused },
        writing: {
            published: "done",
            // look for the space's object, which this store lacks
            sent: ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${spaceId}' not found`],
        },
    });
});

/** Open a remote home that records the methods pushed to it and refuses them. */
function refusingHome(refused: Failure): {
    readonly home: ObjectRemote;
    readonly pushed: unknown[];
} {
    const pushed: unknown[] = [];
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

    return { home, pushed };
}

/** Store a realm's row as a replica of its home, reached through a remote when given. */
async function openRealms(
    world: Environment,
    remote?: ObjectRemote,
    served: "notes" | "realms" = "notes",
) {
    // store a realm's row as a replica of its home, enclosing the notes the store serves
    const realm = defineObject(
        {
            name: "realm",
            plural: "realms",
            title: t`${plural(argument("count"), { one: "realm", other: "realms" })}`,
            scope: "universe",
            fields: { title: field.string() },
            container: "partition",
            access: {
                permissions: { read: none(), write: none() },
            },
        },
        (method) => ({
            rename: method.update({ fields: ["title"] }),
            /** Archive the realm, which its home implements. */
            archive: method.mutation({
                title: t`Archive`,
                permission: "write",
                output: schema.object({ archivedAt: schema.number() }),
            }),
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
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: realm,
            fields: { text: field.string() },
            access: {
                permissions: { read: none(), write: none() },
            },
        },
        (method) => ({ create: method.create() }),
    );
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { note }, tables: [] }],
                // replicate the realms, which their home serves
                follows: [realm],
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
    const store = new ObjectStore({
        servers: [
            testLocal(
                defineServer(
                    definePackage({
                        ...testIdentity,
                        objects: served === "realms" ? [note, realm] : [note],
                    }),
                    {},
                ),
            ),
        ],
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(realmId),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: note.package },
        ...(remote === undefined ? {} : { remote }),
    });

    return { store, realm, realmId, owner };
}

/** How long a short grant lasts, in milliseconds. */
const GRANT_MILLISECONDS = 300;

/** A grant of every permission in the space. */
const EVERYTHING: GrantPermission = { permission: WILDCARD, scope: spaceId };

/** Open the space's store of tasks, as each start of its server does. */
async function openTaskStore(
    database: TestDatabase["database"],
    world: Environment,
): Promise<ObjectStore> {
    return await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, team, remark, taskVersion, folder, relationship]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: task.package,
        },
    });
}

/** Serve two tasks of the first user and follow them as the second, or an app acting for them. */
async function serveTasks(world: Environment, approved?: readonly GrantPermission[]) {
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // insert two tasks of the first user
    const insert = async (title: string, writer = users.frank) => {
        const id = Identifier.create("task", world);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(task.table).values(
                    Table.completeRow(
                        task.table,
                        Table.values(task.table, {
                            id,
                            scope: spaceId,
                            owner: principal.user.reference(Scope.universe.id, writer),
                            title,
                            estimate: 5,
                            createdAt: world.clock.now(),
                            updatedAt: world.clock.now(),
                        }),
                    ),
                ),
        );

        return id;
    };
    const first = await insert("First");
    const second = await insert("Second");

    // serve methods as each user and follow the tasks the second user sees
    const store = await openTaskStore(database, world);
    const controller = new AbortController();
    onTestFinished(() => controller.abort());

    // let an app the space approves act for the second user, or follow as the user
    const access = new TestAccess(database, world);
    const app = principal.installation.reference(spaceId, "tasks");
    const approve = async (permissions: readonly GrantPermission[]) =>
        await access.approve(app, permissions);
    const delegated = async () => {
        const user = principal.user.reference(Scope.universe.id, users.grace);

        return { actors: [app], grants: [await access.replicateGrant(user, app, [EVERYTHING])] };
    };
    if (approved !== undefined) {
        await approve(approved);
    }
    const context = userContext(users.grace, spaceId, {
        environment: world,
        signal: controller.signal,
        ...(approved === undefined ? {} : await delegated()),
    });
    const execute = async <
        Object extends typeof task | typeof team | typeof relationship,
        Name extends CallableName<Object>,
    >(
        caller: Identifier<"user">,
        object: Object,
        name: Name,
        input: NoInfer<RequestInput<Object, Name>>,
    ): Promise<MethodOutput<Object, Name>> => {
        return request(
            store,
            object,
            name,
            spaceId,
            input,
            userContext(caller, spaceId, { environment: world }),
        );
    };
    const pages = store.source.relay(
        {
            ...store.source.durablePublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: {},
            }),
            revision: FOLLOWER_REVISION,
        },
        context,
    );
    const next = async (): Promise<[boolean, string, unknown, unknown][]> => {
        // read the next page with task rows, past bare pages and grants
        let page = await nextPage(pages);
        while (taskChanges(page).length === 0) {
            page = await nextPage(pages);
        }
        const tasks = taskChanges(page);

        return tasks.map((change) => [
            page.reset,
            change.operation,
            change.row["title"],
            change.row["estimate"],
        ]);
    };

    // read a snapshot of every object type while no task exists yet
    const snapshot: Page[] = [];
    while (snapshot.at(-1)?.complete !== true) {
        snapshot.push(await nextPage(pages));
    }
    expect(snapshot.flatMap(taskChanges)).toEqual([]);

    return { database, store, insert, execute, next, approve, first, second };
}

test("follow visible tasks", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { database, execute, next, first, second } = await serveTasks(world);

    // select the task a grant relates the caller to
    const viewer = principal.user.reference("universe", users.grace);
    const shared = await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: viewer,
    });
    expect(await next()).toEqual([[false, "insert", "First", undefined]]);

    // send changes of visible tasks, never of invisible ones
    await execute(users.frank, task, "update", {
        id: second,
        requestId: RequestId.create(world),
        revision: 1,
        title: "Hidden",
    });
    await execute(users.frank, task, "update", {
        id: first,
        requestId: RequestId.create(world),
        revision: 1,
        title: "Renamed",
    });
    expect(await next()).toEqual([[false, "update", "Renamed", undefined]]);

    // select the task once ownership moves to the caller, and drop it when ownership leaves
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set(
                    Table.values(task.table, {
                        owner: principal.user.reference(Scope.universe.id, users.grace),
                    }),
                )
                .where(eq(task.table.id, second)),
    );
    expect(await next()).toEqual([[false, "insert", "Hidden", 5]]);
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set(
                    Table.values(task.table, {
                        owner: principal.user.reference(Scope.universe.id, users.frank),
                    }),
                )
                .where(eq(task.table.id, second)),
    );
    expect(await next()).toEqual([[false, "delete", undefined, undefined]]);

    // leave the task once the grant is revoked
    await execute(users.frank, relationship, "delete", {
        id: shared.id,
        requestId: RequestId.create(world),
    });
    expect(await next()).toEqual([[false, "delete", undefined, undefined]]);
});

test("follow team grants", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { database, execute, next, first } = await serveTasks(world);

    // let the first user's team view the first task, before the caller belongs to it
    const teamId = schema.identifier("team").parse(`team-${Uuid.v7(world)}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(team.table).values(
                Table.completeRow(
                    team.table,
                    Table.values(team.table, {
                        id: teamId,
                        scope: spaceId,
                        owner: principal.user.reference(Scope.universe.id, users.frank),
                        createdAt: world.clock.now(),
                        updatedAt: world.clock.now(),
                    }),
                ),
            ),
    );
    const shared = await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: { ...team.reference(spaceId, teamId), relation: "member" },
    });

    // select the task once the caller joins the team, only a relationship on the team
    const joined = await execute(users.frank, relationship, "create", {
        object: team.reference(spaceId, teamId),
        requestId: RequestId.create(world),
        relation: "member",
        subject: principal.user.reference("universe", users.grace),
    });
    expect(await next()).toEqual([[false, "insert", "First", undefined]]);

    // drop the task once the team's grant is revoked
    await execute(users.frank, relationship, "delete", {
        id: shared.id,
        requestId: RequestId.create(world),
    });
    expect(await next()).toEqual([[false, "delete", undefined, undefined]]);

    // select it again through a new team grant, and drop it once the caller leaves the team
    await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: { ...team.reference(spaceId, teamId), relation: "member" },
    });
    expect(await next()).toEqual([[false, "insert", "First", undefined]]);
    await execute(users.frank, relationship, "delete", {
        id: joined.id,
        requestId: RequestId.create(world),
    });
    expect(await next()).toEqual([[false, "delete", undefined, undefined]]);
});

/** The changes that leave a stream behind the positions a feed keeps, more than eight. */
const BEHIND = 10;

/** The ways to a task that a person gains while connected and loses while away. */
const WAYS = ["a share", "a team", "a role in the space"] as const;

test.each(WAYS)("take a task back that %s gave while connected", async (way) => {
    // connect a device of a person who sees no task, and give the way to it
    const world = testSimulation().environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    const give = await openWay(served, world, way);
    let take: (() => Promise<unknown>) | undefined;
    await device.follow(async () => {
        take = await give();
    }, served.first);
    const connected = device.has(served.first);

    // take the way while the device is away, and connect it again until a later task arrives
    await take?.();
    await device.follow(undefined, await served.insert("Later", users.grace));

    // take the task back, and refuse to change it
    const renamed = served.execute(users.grace, task, "update", {
        id: served.first,
        requestId: RequestId.create(world),
        revision: 1,
        title: "Renamed",
    });
    expect([connected, device.has(served.first), await refusal(renamed)]).toEqual([
        true,
        false,
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `task '${served.first}' not found`],
    ]);
});

test("start over once after a relationship expires", async () => {
    // share a task with a person for a short time while their device follows
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    await device.follow(
        async () =>
            await served.execute(users.frank, relationship, "create", {
                object: task.reference(spaceId, served.first),
                requestId: RequestId.create(world),
                relation: "viewer",
                subject: principal.user.reference("universe", users.grace),
                expiresAt: world.clock.now() + GRANT_MILLISECONDS,
            }),
        served.first,
    );
    const connected = [device.has(served.first), device.resets];

    // connect again after the share expired, then once more
    await simulation.jump(world.clock.now() + GRANT_MILLISECONDS);
    await device.follow(undefined, await served.insert("Second", users.grace));
    const expired = [device.has(served.first), device.resets];
    await device.follow(undefined, await served.insert("Third", users.grace));
    expect([connected, expired, [device.has(served.first), device.resets]]).toEqual([
        [true, 1],
        [false, 2],
        [false, 2],
    ]);
});

test("start over once from a record of an earlier release", async () => {
    // follow a task to its first complete page
    const world = testSimulation().environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    const own = await served.insert("Own", users.grace);
    await device.follow(undefined, own);

    // connect with the record as release 187 wrote it, which starts with the caller's digest alone
    device.access = device.access?.replace("caller:", "");
    await device.follow(undefined, await served.insert("Second", users.grace));
    const started = device.resets;

    // connect again with the record of this release
    await device.follow(undefined, await served.insert("Third", users.grace));
    expect([started, device.resets]).toEqual([2, 2]);
});

test("take a task back that two teams gave in turn", async () => {
    // read a task through the red team
    const world = testSimulation().environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    const { red, blue } = await openTeams(served, world);
    const leaveRed = await red.join();
    const unshareRed = await red.share();
    await blue.share();
    await device.follow();

    // move to the blue team while connected, so that the task stays and the red share ends
    const leaves: (() => Promise<unknown>)[] = [];
    await device.follow(async () => {
        leaves.push(await blue.join());
        await leaveRed();
        await unshareRed();
    });
    const connected = device.has(served.first);

    // go back to the red team while away
    await nth(leaves, 0)();
    await red.join();
    await device.follow();
    expect([connected, device.has(served.first)]).toEqual([true, false]);
});

test("show a task shared with a team that a person left and joined again", async () => {
    // follow as a member of a team without a task
    const world = testSimulation().environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    const { red } = await openTeams(served, world);
    const leave = await red.join();
    await device.follow();

    // leave the team while connected, and share a task with it then
    await device.follow(async () => {
        await leave();
        await red.share();
    });
    const connected = device.has(served.first);

    // join it again while away
    await red.join();
    await device.follow();
    expect([connected, device.has(served.first)]).toEqual([false, true]);
});

test.each(["before", "after"])(
    "take a task back from a slow device, lost %s it fell behind",
    async (moment) => {
        // connect two devices of a person who sees a task through a team
        const world = testSimulation().environment("test");
        const served = await serveTasks(world);
        const stopping = new AbortController();
        onTestFinished(() => stopping.abort());
        const { red } = await openTeams(served, world);
        const leave = await red.join();
        await red.share();
        const [slow, fast] = [new TaskDevice(served.store), new TaskDevice(served.store)];
        const [later, sooner] = [slow.open(stopping.signal), fast.open(stopping.signal)];
        await slow.read(later);
        await fast.read(sooner);

        // read a task on both at once, so that they share one evaluation
        const shared = await served.insert("Shared", users.grace);
        await Promise.all([slow.read(later, shared), fast.read(sooner, shared)]);

        // leave the team before or after the fast device reads on alone
        if (moment === "before") {
            await leave();
        }
        for (let index = 0; index < BEHIND; index += 1) {
            await fast.read(sooner, await served.insert(`Later ${index}`, users.grace));
        }
        if (moment === "after") {
            await leave();
        }

        // read both to the head, the slow one first
        await slow.read(later);
        await fast.read(sooner);
        expect([slow.has(served.first), fast.has(served.first)]).toEqual([false, false]);
    },
);

test.each([
    ["the same server", 1],
    ["a new server", 2],
] as const)("take a task back after a compaction from %s", async (server, resets) => {
    // connect two devices of a person who sees a task through a team, sharing one evaluation
    const world = testSimulation().environment("test");
    const served = await serveTasks(world);
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const { red } = await openTeams(served, world);
    const leave = await red.join();
    await red.share();
    const [slow, fast] = [new TaskDevice(served.store), new TaskDevice(served.store)];
    const [later, sooner] = [slow.open(stopping.signal), fast.open(stopping.signal)];
    await slow.read(later);
    await fast.read(sooner);
    const shared = await served.insert("Shared", users.grace);
    await Promise.all([slow.read(later, shared), fast.read(sooner, shared)]);

    // leave the team, let the fast device read on alone, and drop the log's changes
    await leave();
    for (let index = 0; index < BEHIND; index += 1) {
        await fast.read(sooner, await served.insert(`Later ${index}`, users.grace));
    }
    const now = world.clock.now();
    await served.database.log.compact(now + 1, now);

    // read on from the feed's memory, or start over where only the log had the changes
    if (server === "the same server") {
        await slow.read(later);
    } else {
        slow.move(await openTaskStore(served.database, world));
        await slow.follow();
    }
    expect([slow.has(served.first), slow.resets]).toEqual([false, resets]);
});

test("take a task back that is lost as the space changes", async () => {
    // connect a member of a team that sees a task
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const served = await serveTasks(world);
    const device = new TaskDevice(served.store);
    const { red } = await openTeams(served, world);
    await red.join();
    await red.share();
    const stopping = new AbortController();
    onTestFinished(() => stopping.abort());
    const pages = device.open(stopping.signal);
    await device.read(pages);

    // take every membership and change the space's row in one step, before the device reads on
    await served.database.transaction(async (transaction) => {
        await transaction
            .delete(accessRelationship)
            .where(eq(accessRelationship.relation, "member"));
        await transaction
            .update(Scope.table)
            .set({ cappedAt: 1 })
            .where(eq(Scope.table.scope, spaceId));
    });
    await simulation.idle();
    await device.read(pages);
    expect(device.has(served.first)).toBe(false);
});

/** The queries that read a replica's task: change by change, and as a whole. */
const REPLICA_QUERIES = {
    plain: task.query(),
    limited: task.query({ limit: 10 }),
    related: task.query({ with: { taskVersions: true } }),
};

/** The moments at which a task leaves a replica, as a device follows it. */
const MOMENTS = ["connected", "away", "restarted"] as const;

test.each(
    Object.entries(REPLICA_QUERIES).flatMap(([name, query]) =>
        MOMENTS.map((moment) => [moment, name, query] as const),
    ),
)("drop a replica's task while %s from a %s query", async (moment, _name, query) => {
    // read the task on two devices
    const world = testSimulation().environment("test");
    const { database, store } = await serveTasks(world);
    const { id, insert, include, exclude } = await openReplicaTask(database, world);
    await insert();
    await include();
    const devices = [new TaskDevice(store, query), new TaskDevice(store, query)];
    await Promise.all(devices.map((device) => device.follow()));
    const before = devices.map((device) => device.has(id));

    // delete it as the replica does, before a new server when it restarts
    if (moment === "connected") {
        await nth(devices, 0).follow(exclude);
        await nth(devices, 1).follow();
    } else {
        await exclude();
        if (moment === "restarted") {
            const restarted = await openTaskStore(database, world);
            devices.forEach((device) => device.move(restarted));
        }
        await Promise.all(devices.map((device) => device.follow()));
    }
    expect([before, devices.map((device) => device.has(id))]).toEqual([
        [true, true],
        [false, false],
    ]);
});

test.each(Object.entries(REPLICA_QUERIES))(
    "send a task once its key arrives to a %s query",
    async (_name, query) => {
        // store the task without its key
        const world = testSimulation().environment("test");
        const { database, store } = await serveTasks(world);
        const { id, insert, include } = await openReplicaTask(database, world);
        await insert();
        const device = new TaskDevice(store, query);
        await device.follow();
        const before = device.has(id);

        // write the key while the device follows
        await device.follow(include);
        expect([before, device.has(id)]).toEqual([false, true]);
    },
);

test.each(["connected", "away"])(
    "drop a replica's task its person may no longer write while %s",
    async (moment) => {
        // store another space's task of the person, following the tasks they may write
        const world = testSimulation().environment("test");
        const { database, store } = await serveTasks(world);
        const { id, other, insert, include } = await openReplicaTask(database, world, users.grace);
        await openSpace(database, world, other);
        await insert();
        await include();
        const device = new TaskDevice(store, task.query({ permission: "write" }));
        await device.follow();
        const before = device.has(id);

        // give the task to another person, who alone may write it
        const owner = principal.user.reference(Scope.universe.id, users.frank);
        const give = async () =>
            await database.transaction(
                async (transaction) =>
                    await transaction
                        .update(task.table)
                        .set(Table.values(task.table, { owner }))
                        .where(eq(task.table.id, id)),
            );
        if (moment === "connected") {
            await device.follow(give);
        } else {
            await give();
            await device.follow();
        }
        expect([before, device.has(id), device.resets]).toEqual([true, false, 1]);
    },
);

/** Open a replica for a person, with ways to store another space's task in it and to drop it. */
async function openReplicaTask(
    database: TestDatabase["database"],
    world: Environment,
    owner = users.frank,
) {
    // record the replica with its subscription
    const other = Identifier.create("space", world);
    const id = Identifier.create("task", world);
    const reader = principal.user.reference(Scope.universe.id, users.grace);
    const now = world.clock.now();
    const table = task.table[TABLE].sqlName;
    const record = { name: "tasks", scope: other };
    const key = JSON.stringify([table, id]);
    await database.transaction(async (transaction) => {
        await transaction.upsert(replica, [{ ...record, tables: [table] }]);
        await transaction.upsert(replicaScope, [{ ...record, table, living: other }]);
        await transaction.insert(replicaSubscription).values(
            ReplicaSet.subscriptionColumns(
                record,
                {
                    ...record,
                    publication: DURABLE_PUBLICATION,
                    target: spaceId,
                    subject: reader,
                    parameters: {},
                },
                "caller",
                "pull",
            ),
        );
    });

    // write the task, and its key
    const row = Table.completeRow(
        task.table,
        Table.values(task.table, {
            id,
            scope: other,
            owner: principal.user.reference(Scope.universe.id, owner),
            title: "Elsewhere",
            createdAt: now,
            updatedAt: now,
        }),
    );
    const insert = async () =>
        await database.transaction(
            async (transaction) => await transaction.upsert(task.table, [row]),
        );
    const include = async () =>
        await database.transaction(
            async (transaction) =>
                await transaction.upsert(replicaKey, [{ ...record, table, key, concealed: [] }]),
        );

    // drop the task with its key
    const exclude = async () =>
        await database.transaction(async (transaction) => {
            await transaction.delete(replicaKey).where(eq(replicaKey.key, key));
            await transaction.delete(task.table).where(eq(task.table.id, id));
        });

    return { id, other, insert, include, exclude };
}

/** Open two teams of the space, with ways to join each and to share the first task with it. */
async function openTeams(
    served: Awaited<ReturnType<typeof serveTasks>>,
    world: Environment,
): Promise<Record<"red" | "blue", Awaited<ReturnType<typeof openTeam>>>> {
    return { red: await openTeam(served, world), blue: await openTeam(served, world) };
}

/** Open a team of the space, with a way to join it and to share the first task with it. */
async function openTeam(
    { database, execute, first }: Awaited<ReturnType<typeof serveTasks>>,
    world: Environment,
) {
    // insert the team
    const id = Identifier.create("team", world);
    const owner = principal.user.reference(Scope.universe.id, users.frank);
    const now = world.clock.now();
    const values = { id, scope: spaceId, owner, createdAt: now, updatedAt: now };
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(team.table)
                .values(Table.completeRow(team.table, Table.values(team.table, values))),
    );

    // relate to it, returning how to end that
    const group = team.reference(spaceId, id);
    const joining = principal.user.reference("universe", users.grace);
    const object = task.reference(spaceId, first);

    return {
        join: () => relate(execute, world, { object: group, relation: "member", subject: joining }),
        share: () =>
            relate(execute, world, {
                object,
                relation: "viewer",
                subject: { ...group, relation: "member" },
            }),
    };
}

/** Create a relationship, returning how to delete it. */
async function relate(
    execute: Awaited<ReturnType<typeof serveTasks>>["execute"],
    world: Environment,
    input: Omit<RequestInput<typeof relationship, "create">, "requestId">,
): Promise<() => Promise<unknown>> {
    const { id } = await execute(users.frank, relationship, "create", {
        ...input,
        requestId: RequestId.create(world),
    });

    return () =>
        execute(users.frank, relationship, "delete", { id, requestId: RequestId.create(world) });
}

/** Prepare a way to the first task for a caller, returning how to give it and take it back. */
async function openWay(
    served: Awaited<ReturnType<typeof serveTasks>>,
    world: Environment,
    way: (typeof WAYS)[number],
): Promise<() => Promise<() => Promise<unknown>>> {
    const { database, execute, first } = served;
    const subject = principal.user.reference("universe", users.grace);
    // share the task itself
    if (way === "a share") {
        const object = task.reference(spaceId, first);

        return () => relate(execute, world, { object, relation: "viewer", subject });
    }
    // share it with a team that the person joins
    else if (way === "a team") {
        const { join, share } = await openTeam(served, world);
        await share();

        return join;
    }
    // give a role that reads every task of the space
    else {
        return async () => {
            const id = Identifier.create("relationship", world);
            await new TestAccess(database, world).relate({
                id,
                object: space.reference(Scope.universe.id, spaceId),
                role: Role.EDITOR.id,
                subject,
                createdAt: 0,
                expiresAt: null,
            });

            return () =>
                database.transaction(
                    async (transaction) =>
                        await transaction
                            .delete(accessRelationship)
                            .where(eq(accessRelationship.id, id)),
                );
        };
    }
}

/** A device of a person following the tasks of a space, as it records its position and access. */
class TaskDevice {
    /** The store it follows. */
    #store: ObjectStore;
    /** The query it follows. */
    readonly #query: ObjectQueryInput;
    /** The identifiers of its tasks. */
    readonly #tasks: Set<string>;
    /** The pages of an unfinished run. */
    readonly #staged: Page[] = [];
    /** The position of its last complete page. */
    #after: Page["position"] | undefined;
    /** The access it recorded. */
    access: string | undefined;
    /** The number of times it started over. */
    resets: number;

    /** Start without a task. */
    constructor(store: ObjectStore, query = task.query()) {
        // take the store with nothing recorded
        this.#store = store;
        this.#query = query;
        this.#tasks = new Set();
        this.#after = undefined;
        this.access = undefined;
        this.resets = 0;
    }

    /** Report whether it has a task. */
    has(id: string): boolean {
        return this.#tasks.has(id);
    }

    /** Follow another store from here on, as the server started again. */
    move(store: ObjectStore): void {
        this.#store = store;
    }

    /** Connect until a task arrives, or the head of the log, doing some work once connected. */
    async follow(work?: () => Promise<unknown>, until?: string): Promise<void> {
        const stopping = new AbortController();
        const pages = this.open(stopping.signal);
        await this.read(pages);
        await work?.();
        await this.read(pages, until);
        stopping.abort();
    }

    /** Read pages until a task is there, or up to the head of the log. */
    async read(pages: AsyncGenerator<Page>, until?: string): Promise<void> {
        // start the stream, then wait until its feed read the head
        let page = nextPage(pages);
        const { feed, database } = this.#store;
        const { sequence } = await database.log.position();
        await feed.next(sequence - 1, AbortSignal.timeout(REPLICA_MILLISECONDS));

        // take pages, making the stream publish its position
        const isRead = () =>
            this.#staged.length === 0 &&
            (until === undefined ? (this.#after?.sequence ?? 0) >= sequence : this.has(until));
        feed.beat();
        this.#take(await page);
        while (!isRead()) {
            page = nextPage(pages);
            feed.beat();
            this.#take(await page);
        }
    }

    /** Open a stream from the recorded position. */
    open(signal: AbortSignal): AsyncGenerator<Page> {
        const { environment } = this.#store;
        const context = userContext(users.grace, spaceId, { environment, signal });
        const subscription = {
            ...this.#store.source.durablePublication.subscription({
                name: "objects",
                scope: spaceId,
                target: spaceId,
                parameters: { queries: { tasks: this.#query } },
            }),
            revision: FOLLOWER_REVISION,
            ...(this.#after === undefined ? {} : { after: this.#after }),
            ...(this.access === undefined ? {} : { access: this.access }),
        };

        return this.#store.source.relay(subscription, context);
    }

    /** Take a page, applying a run of them at its complete one. */
    #take(page: Page): void {
        this.#staged.push(page);
        if (page.complete) {
            for (const staged of this.#staged.splice(0)) {
                this.#apply(staged);
            }
        }
    }

    /** Apply a page's tasks, its position and its access. */
    #apply(page: Page): void {
        // start over on a reset
        if (page.reset) {
            this.#tasks.clear();
            this.resets += 1;
        }

        // take or let go of each task
        for (const { operation, row } of taskChanges(page)) {
            const id = schema.string().parse(row["id"]);
            if (operation === "delete") {
                this.#tasks.delete(id);
            } else {
                this.#tasks.add(id);
            }
        }

        // record how far it is, and what decided it
        if (page.complete) {
            this.#after = page.position;
            this.access = page.access ?? this.access;
        }
    }
}

test("drop expired grants", async () => {
    // run in a world of its own, moving its time while the stream waits
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const { execute, next, first } = await serveTasks(world);

    // select a task through a grant that expires shortly
    await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: principal.user.reference("universe", users.grace),
        expiresAt: world.clock.now() + GRANT_MILLISECONDS,
    });
    expect(await simulation.wait(next())).toEqual([[false, "insert", "First", undefined]]);

    // drop it once the grant expires
    expect(await simulation.wait(next())).toEqual([[false, "delete", undefined, undefined]]);
});

test("drop rows once a space narrows its grant", async () => {
    // follow as an app the space lets do everything
    const world = testSimulation().environment("test");
    const { execute, next, approve, first } = await serveTasks(world, [EVERYTHING]);

    // select a task shared with the user
    await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: principal.user.reference("universe", users.grace),
    });
    expect(await next()).toEqual([[false, "insert", "First", undefined]]);

    // drop it once the space lets the app read the space alone
    await approve([{ permission: space.permission("read"), scope: spaceId }]);
    expect(await next()).toEqual([[false, "delete", undefined, undefined]]);

    // select it again once the space lets the app do everything
    await approve([EVERYTHING]);
    expect(await next()).toEqual([[false, "insert", "First", undefined]]);
});

test("drop rows once a granted permission lapses", async () => {
    // run in a world of its own, moving its time while the stream waits
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // follow as an app the space lets do everything for a short time
    const until = world.clock.now() + GRANT_MILLISECONDS;
    const { execute, next, first } = await serveTasks(world, [
        { permission: space.permission("read"), scope: spaceId },
        { ...EVERYTHING, until },
    ]);

    // select a task shared with the user
    await execute(users.frank, relationship, "create", {
        object: task.reference(spaceId, first),
        requestId: RequestId.create(world),
        relation: "viewer",
        subject: principal.user.reference("universe", users.grace),
    });
    expect(await simulation.wait(next())).toEqual([[false, "insert", "First", undefined]]);

    // drop it once the permission lapses
    expect(await simulation.wait(next())).toEqual([[false, "delete", undefined, undefined]]);
    expect(world.clock.now()).toBe(until);
});

/** Read the next page of a sync stream, refusing an ended stream. */
async function nextPage(pages: AsyncGenerator<Page>): Promise<Page> {
    const read = await pages.next();
    if (read.done === true) {
        throw new TypeError("the sync stream ended");
    }

    return read.value;
}

test("follow a scope's chain in process", async () => {
    // home a space below the universe, then create a note as ada, owning the space through its chain
    const { world, ada, note, scope, store, storage } = await openChained();
    const owners = await storage.database
        .select({ subject: accessRelationship.subjectId, role: accessRelationship.roleId })
        .from(accessRelationship)
        .where(eq(accessRelationship.objectId, scope.id));
    const context = AccessContext.of(Caller.of(ada), world.clock.now());
    await store.mutate(context, {
        id: RequestId.create(world),
        calls: [note.call("create", { spaceId: scope.id, title: "Bread" })],
    });
    const notes = await store.query(context, note.call("list", { spaceId: scope.id }));

    // own the space at its home as the universe's ownership arrives, and list ada's note
    expect({
        owners,
        titles: notes.items.map((entry) => entry.title),
    }).toEqual({ owners: [{ subject: users.ada, role: Role.OWNER.id }], titles: ["Bread"] });
});

test("follow a type after another at a chained home", async () => {
    // home a space below the universe, and write a note there as ada
    const { world, ada, note, notebook, scope, store } = await openChained();
    const context = AccessContext.of(Caller.of(ada), world.clock.now());
    await store.mutate(context, {
        id: RequestId.create(world),
        calls: [note.call("create", { spaceId: scope.id, title: "Bread" })],
    });

    // follow the notebooks from a device of ada's, then the notes
    const device = await openDevice({ world, note, notebook, scope, store }, ada);
    const notebooks = device.$collection(notebook).findMany().subscribe();
    onTestFinished(() => notebooks.close());
    await notebooks.ready;
    const notes = device.$collection(note).findMany().subscribe();
    onTestFinished(() => notes.close());
    await notes.ready;

    // expect the notes written before they were followed
    expect({
        notebooks: (await notebooks.read()).map((row) => row.title),
        notes: (await notes.read()).map((row) => row.title),
    }).toEqual({ notebooks: [], notes: ["Bread"] });
});

test("decide a chained home's notes for its in-process signer", async () => {
    // home a space below the universe, and write a note there as ada
    const chained = await openChained();
    const { world, ada, note, store } = chained;
    const context = AccessContext.of(Caller.of(ada), world.clock.now());
    await store.mutate(context, {
        id: RequestId.create(world),
        calls: [note.call("create", { spaceId: chained.scope.id, title: "Bread" })],
    });

    // follow the notes from a device of ada's and one of another person's, signed in process
    const other = principal.user.reference(Scope.universe.id, users.other);
    const follow = async (caller: typeof ada) => {
        const device = await openDevice(chained, caller);
        const notes = device.$collection(note).findMany().subscribe();
        onTestFinished(() => notes.close());
        await notes.ready;

        return (await notes.read()).map((row) => row.title);
    };

    // expect only ada's device to receive her note, as the other person cannot read the space
    expect({ ada: await follow(ada), other: await follow(other) }).toEqual({
        ada: ["Bread"],
        other: [],
    });
});

/** Open a device of a chained space's notes and notebooks, signed in process as a caller. */
async function openDevice(
    chained: Pick<
        Awaited<ReturnType<typeof openChained>>,
        "world" | "note" | "notebook" | "scope" | "store"
    >,
    caller: Awaited<ReturnType<typeof openChained>>["ada"],
) {
    // store the device's rows in a local database
    const { world, note, notebook, scope, store } = chained;
    const objects = { note, notebook };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), {
        environment: world,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());

    // follow the space through the store's in-process remote, signed as the caller
    await DeviceReplica.migrate(storage.database, scope.id, objects);
    const device = await DeviceReplica.open({
        environment: world,
        database: storage.database,
        objects,
        scope: scope.id,
        caller,
        remote: store.asRemote(Caller.of(caller)),
    });
    const loops = new TaskGroup();
    loops.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await loops.close();
        await device.$close();
    });

    return device;
}

/** Home a space below the universe's home in process, with notes and notebooks, owned by ada. */
async function openChained() {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const ada = principal.user.reference(Scope.universe.id, users.ada);
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: {
                    read: through("scope", "read"),
                    write: through("scope", "manage"),
                },
            },
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );
    const notebook = defineObject(
        {
            name: "notebook",
            plural: "notebooks",
            title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: {
                    read: through("scope", "read"),
                    write: through("scope", "manage"),
                },
            },
        },
        (method) => ({ list: method.list(), create: method.create() }),
    );

    // home the universe, and create a space there owned by ada
    const homing = await TestDatabase.create(ObjectStore.declare([], [], []), {
        isMigrated: true,
        environment: world,
    });
    const home = await ObjectStore.memory(
        universe.reference(Scope.universe.id, Scope.universe.id),
        {
            servers: [],
            policies: [space],
            chain: async () => undefined,
            principal: Scope.universe,
            blobs: testBlobs(homing.database, world),
            origin: { package: PackageVersion.of(objectPackage) },
            environment: world,
        },
    );
    const scope = space.reference(Scope.universe.id, Identifier.create("space", world));
    await home.database.commit(async (transaction) => {
        const authorization = new Authorization(
            home.authorizer,
            transaction,
            () => AccessContext.of(Caller.of(home.principal), world.clock.now()),
            world,
            { within: async () => [] },
        );
        await authorization.create(scope, { owner: ada });
    });

    // receive the space at its home, following its chain from the universe's home in process
    const servers = serversOf([note, notebook]);
    const storage = await TestDatabase.create(
        ObjectStore.declare(
            servers.map((each) => each.implementation.package),
            [],
            [],
        ),
        {
            isMigrated: true,
            environment: world,
        },
    );
    onTestFinished(async () => {
        await Promise.all([homing.close(), storage.close()]);
    });
    const subject = Subject.parse(scope);
    const store = await ObjectStore.memory(scope, {
        servers,
        chain: async () => ({ kind: "home", parent: Scope.universe.id }),
        publisher: () => home.source.publisher(subject),
        principal: subject,
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: note.package },
        environment: world,
    });
    const controller = new AbortController();
    const loops = new TaskGroup(controller.signal);
    loops.run((signal) => store.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await loops.join();
    });

    // wait for the space's chain
    const head = await homing.database.log.position();
    await new ReplicaSet(storage.database).wait(Scope.universe.id, head, controller.signal);

    return { world, ada, note, notebook, scope, store, storage };
}

/** Read a page's changes to task rows. */
function taskChanges(page: Page) {
    return page.changes.filter((change) => change.table === task.table[TABLE].sqlName);
}
