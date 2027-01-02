import { Call, ReplicaSet, RequestId, Scope, type Page, SyncError } from "@destack/sync";
import { Failure } from "@destack/error";
import { worldTelemetry } from "../test/world.ts";
import {
    testSimulation,
    testIdentity,
    FeedPublisher,
    testEvents,
    serversOf,
    TestObjectStore,
} from "../test/index.ts";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { expect, expectTypeOf, onTestFinished, test, refusal } from "@destack/test";
import type { FindInput } from "../query/item.ts";
import {
    none,
    principal,
    relation,
    accessTables,
    AccessContext,
    Caller,
    AccessError,
    Role,
    anyone,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase, eq, Expression, now, Table } from "@destack/db";
import { ControlLoop, type DatabaseConnection } from "@destack/db/database";
import { Duration, Identifier, present, schema, nth } from "@destack/schema";
import { QUERY_TTL } from "../replica/shape.ts";
import { DurableParameters } from "../replica/replica.ts";
import { ObjectSync, type Signer } from "../replica/remote.ts";
import { definePackage } from "@destack/object";
import { ObjectCollection, ObjectSource, Subscription } from "@destack/object/client";
import { Recording } from "@destack/test/scenario";
import { Feed } from "@destack/sync/dataflow";
import {
    defineObject,
    EVERY_SCOPE,
    field,
    propagated,
    tablesOf,
    shareable,
    ViewSource,
} from "../index.ts";
import { ObjectConnection, type ObjectRemote } from "./index.ts";
import { DeviceReplica } from "../device/index.ts";
import { ObjectError } from "../error/error.ts";
import { ObjectStore } from "../server/index.ts";
import { Bookmark } from "../procedure/bookmark.ts";
import { spacePrincipal, space, openSpace } from "../test/space.ts";
import { TEST_CONNECTION_URL } from "../test/caller.ts";
import { calledPath, tapSocket } from "../../tests/fixture/socket.ts";
import { userContext, users, userName } from "../../tests/fixture/user.ts";
import { Environment, TaskGroup } from "@destack/environment";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { TestRemote } from "../test/publisher.ts";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { edit, note, notebook } from "../test/note.ts";
import { presence } from "../presence/presence.ts";
import { EventTime } from "@destack/event";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { ChannelReplica } from "./browser.ts";
import { type BrowserTabWorker, DeviceElection } from "./election.ts";
import { type BrowserDevice } from "../device/browser.ts";
import { deviceDatabase, deviceWorker, holdRemote } from "../../tests/fixture/browser.ts";
import { BrowserSimulation } from "@destack/environment/browser/simulation";

/** How long a commit may take to arrive at a replica: 5 s, far above the milliseconds it takes. */
const REPLICA_MILLISECONDS = 5000;

/** How far to move the clock past a store's wait for a replica: a minute, far above its 5 s. */
const PAST_REPLICA_MILLISECONDS = 60_000;

/** An installation mounted in another one's page. */
const MOUNTED = principal.installation.reference(
    spaceId,
    "installation-00000000-0000-7000-8000-000000000001",
);

/** The time of each edit, in Unix microseconds. */
const EDIT_TIME = EventTime.of(1_800_000_000_000);

/** The person whose preferences live at their home. */
const personId = schema.identifier("person").parse("person-01996ab0-0000-7000-8000-000000000031");

/** The person's room, whose machine replicates the person's preferences. */
const roomId = schema.identifier("room").parse("room-01996ab0-0000-7000-8000-000000000032");

/** A person outside the room's chain. */
const otherPersonId = schema
    .identifier("person")
    .parse("person-01996ab0-0000-7000-8000-000000000033");

/** How long a wait may take once the home confirms: 2 s, far below the feed's 10 s heartbeat. */
const CONFIRM_MILLISECONDS = 2000;

/** People, the scopes their preferences live in. */
const person = defineObject({
    name: "person",
    plural: "people",
    title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
    scope: "universe",
    fields: {},
    container: "partition",
    access: {
        relations: { self: { subjects: [principal.user] } },
        permissions: { read: relation("self"), write: none() },
    },
});

/** Rooms within a person, whose replicas store the person's preferences. */
const room = defineObject({
    name: "room",
    plural: "rooms",
    title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
    scope: person,
    fields: {},
    container: "scope",
    access: {
        permissions: { read: none(), write: none() },
    },
});

/** Preferences a person sets, propagated to their rooms. */
const preference = defineObject(
    {
        name: "preference",
        plural: "preferences",
        title: t`${plural(argument("count"), { one: "preference", other: "preferences" })}`,
        scope: [person, room],
        fields: { name: field.string(), value: field.string() },
        access: {
            permissions: { read: none(), write: none() },
        },
        traits: [propagated({})],
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["value"] }),
    }),
);

/** The package serving the preferences. */
const preferences = definePackage({
    ...testIdentity,
    objects: [preference],
});

/** Serve alice's preferences at their home and a replica at her room's machine. */
async function serveHomes(world: Environment, options: { readonly isFollowing?: boolean } = {}) {
    // store alice's person and room at home, with her as owner
    const homeStorage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { person, room, preference }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    const replicateStorage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage],
                follows: [person, room, preference],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([homeStorage.close(), replicateStorage.close()]);
    });
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    const fixture = new TestAccess(homeStorage.database, world);
    await fixture.replicateScope(person.reference(Scope.universe.id, personId), person.policy);
    await fixture.replicateScope(room.reference(personId, roomId), room.policy);
    await fixture.replicateOwner(person.reference(Scope.universe.id, personId), alice);
    await fixture.replicateRelationship(
        person.reference(Scope.universe.id, personId),
        "self",
        alice,
    );
    await homeStorage.database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: personId,
                        scope: Scope.universe.id,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );
    await homeStorage.database.transaction(
        async (transaction) =>
            await transaction.insert(room.table).values(
                Table.completeRow(
                    room.table,
                    Table.values(room.table, {
                        id: roomId,
                        scope: personId,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );

    // serve the preferences at home
    const home = await ObjectStore.memory(space.reference(Scope.universe.id, personId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(personId),
        servers: serversOf([preference]),
        policies: [person, room],
        callKey: testCallKey,
        events: await testEvents(homeStorage.database, world),
        origin: { package: preference.package },
    });

    // replicate the room's scope chain from home into the room's machine and serve the replica
    const feed = new Feed(
        homeStorage.database,
        [...accessTables, person.table, room.table, preference.table],
        {},
    );
    const replica: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(roomId),
        servers: serversOf([preference], {
            follows: [person, room, preference],
            shapes: [HOME_SHAPE],
        }),
        policies: [person, room],
        remote: TestRemote.of(
            FeedPublisher.of(
                feed,
                (subscription) => replica.source.buildReplica(subscription).queries,
            ),
        ),
        callKey: testCallKey,
        events: await testEvents(replicateStorage.database, world),
        origin: { package: preference.package },
    });
    const follow = () => followChain(replica, replicateStorage.database, homeStorage.database);
    if (options.isFollowing !== false) {
        await follow();
    }

    // call each server as alice, recording the requests each receives
    const writes: string[] = [];
    const homeServed = TestObjectStore.serve(home);
    const replicaServed = TestObjectStore.serve(replica);
    const recorded =
        (name: string, served: TestObjectStore) =>
        (scope: string): ObjectConnection =>
            ObjectConnection.open({
                scope,
                url: TEST_CONNECTION_URL,
                authorize: served.as(users.alice).authorize(preferences),
                network: {
                    ...served.as(users.alice).network(preferences),
                    websocket: (url, protocols) =>
                        tapSocket(
                            served.as(users.alice).network(preferences).websocket(url, protocols),
                            (frame) => {
                                // record each procedure the server receives
                                const path = calledPath(frame);
                                if (path !== undefined) {
                                    writes.push(`${name} ${path}`);
                                }

                                return frame;
                            },
                        ),
                },
                homes: (enclosing) => recorded("home", homeServed)(enclosing),
                environment: world,
            });
    onTestFinished(async () => {
        await replicaServed[Symbol.asyncDispose]();
        await homeServed[Symbol.asyncDispose]();
    });

    return {
        environment: world,
        home,
        replica,
        homeDatabase: homeStorage.database,
        follow,
        writes,
        homeConnection: recorded("home", homeServed),
        replicaConnection: recorded("replica", replicaServed),
    };
}

/** Follow the replicas a room's store derives: the universe's rows, then the chains via them. */
async function followChain(
    replica: ObjectStore,
    database: TestDatabase["database"],
    home: TestDatabase["database"],
): Promise<void> {
    // run the store's replicas until the test ends: its consumer lists them, its controller follows each
    const controller = new AbortController();
    const loop = new ControlLoop(database, [replica.syncing()]);
    const tasks = new TaskGroup(controller.signal);
    tasks.run((signal) => loop.run(signal));
    onTestFinished(async () => {
        controller.abort();
        await tasks.join();
    });

    // wait for the requested replicas until the scopes their rows bring request no more, each at the home's head
    const head = await home.log.position();
    const followed = new Set<string>();
    for (let isGrowing = true; isGrowing;) {
        await loop.idle();
        const keys = (await replica.sink.followed())
            .map(({ subscription }) => `${subscription.name} ${subscription.scope}`)
            .filter((entry) => !followed.has(entry));
        for (const key of keys) {
            followed.add(key);
            const [name, scope] = key.split(" ");
            const listed = { name: present(name, "a name"), scope: present(scope, "a scope") };
            await new ReplicaSet(database).waitAt([listed], head, controller.signal);
        }
        isGrowing = keys.length > 0;
    }
}

/** Open alice's client of her room, calling her person's home for its rows. */
async function openRoom(
    world: Environment,
    served: Awaited<ReturnType<typeof serveHomes>>,
    options: {
        readonly isQuerying?: boolean;
        /** Refuse a push to a home before it, none by default. */
        readonly block?: (home: string) => void;
    } = {},
) {
    // replicate the room's preferences on the device
    const storage = await TestDatabase.create(DeviceReplica.tables({ preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    await DeviceReplica.migrate(storage.database, "test", { preference });
    const connection = served.replicaConnection(roomId);
    const remote: ObjectRemote = {
        ...holdRemote(connection, Promise.resolve(), new Set()),
        push: async (home, ...given) => {
            options.block?.(home);

            return connection.push(home, ...given);
        },
    };
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { preference },
        scope: roomId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote,
    });
    const live =
        options.isQuerying === false ? undefined : client.preference.findMany().subscribe();

    // follow and push until the test ends
    const loops = new TaskGroup();
    loops.run((signal) => client.$run(signal));
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        await loops.close();
        await client.$close();
        await storage.close();
    });
    await live?.ready;

    return { client, failures };
}

/** Write alice's theme at her person's home, answering its identifier. */
async function setTheme(home: ObjectStore, value: string): Promise<Identifier<"preference">> {
    const [created] = await home.mutate(
        userContext(users.alice, personId, { environment: home.environment }).access(),
        {
            id: RequestId.create(home.environment),
            calls: [preference.call("create", { scope: personId, name: "theme", value })],
        },
    );

    return schema.identifier("preference").parse(present(created, "the created theme").id);
}

/** Wait until a client's database meets a condition, failing after the replica's bound. */
async function waitFor(client: DeviceReplica, condition: () => Promise<boolean>): Promise<void> {
    await client.$database.log.waitUntil(
        condition,
        client.$environment.clock.timeout(REPLICA_MILLISECONDS),
    );
}

/** Wait until the client's replica has no queued mutation, its home's commits streamed back. */
async function settled(client: DeviceReplica): Promise<void> {
    await waitFor(client, async () => {
        const { pending, executed } = (await client.$inspect()).mutations;

        return pending.length + executed === 0;
    });
}

/** Wait until the client's replica has a preference. */
async function replicatedTo(client: DeviceReplica, id: string): Promise<void> {
    await waitFor(
        client,
        async () => (await client.$row(client.$database, preference, id)) !== undefined,
    );
}

/** Read the theme's value at home. */
async function homeTheme(database: TestDatabase["database"], id: string): Promise<string> {
    const [row] = await database
        .select({ value: preference.table.value })
        .from(preference.table)
        .where(eq(preference.table.id, preference.identifier(id)));

    return present(row, "the theme at home").value;
}

/** A preference's value as a client's replica stores it. */
const Valued = schema.looseObject({ value: schema.string() });

/** The people, their rooms and their preferences at the universe. */
const HOME_SHAPE = {
    scope: Scope.universe.id,
    queries: [
        person.query({}),
        room.query({ scope: EVERY_SCOPE }),
        preference.query({ scope: EVERY_SCOPE }),
    ],
};

test("send enclosing writes home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // wait for alice's theme in her room's replica
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client, failures } = await openRoom(world, served);
    await replicatedTo(client, id);

    // switch it to dark through the room's client
    const submitted = client.preference.update({ id, value: "dark" });
    await submitted.predicted;
    const predicted = Valued.parse(await client.$row(client.$database, preference, id)).value;
    await submitted;
    await settled(client);
    const replicated = Valued.parse(await client.$row(client.$database, preference, id)).value;

    // predict dark at once, push it to the person's home, and settle once the room's replica has it
    expect({
        predicted,
        replicated,
        home: await homeTheme(served.homeDatabase, id),
        writes: served.writes.filter(
            (write) => !write.endsWith("/store/stream") && !write.endsWith("/store/caller"),
        ),
        failures: failures(),
    }).toEqual({
        predicted: "dark",
        replicated: "dark",
        home: "dark",
        writes: ["home /store/push", "replica /store/watermark"],
        failures: [],
    });
});

test("push an unfollowed write without a watermark read", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // open the room without following its preferences
    const served = await serveHomes(world);
    const { client, failures } = await openRoom(world, served, { isQuerying: false });

    // create a preference at the person's home
    const created = await client.preference.create({
        scope: personId,
        name: "font",
        value: "serif",
    });
    await settled(client);

    // expect one push and no watermark read
    expect({
        home: await homeTheme(served.homeDatabase, created.id),
        writes: served.writes.filter(
            (write) => !write.endsWith("/store/stream") && !write.endsWith("/store/caller"),
        ),
        failures: failures(),
    }).toEqual({ home: "serif", writes: ["home /store/push"], failures: [] });
});

test("push replica writes to subscribers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // subscribe alice's client of her room, then write her theme at her person's home
    const served = await serveHomes(world);
    const { client, failures } = await openRoom(world, served);
    const id = await setTheme(served.home, "light");

    // receive the theme through the room's replica into the client's replica
    await replicatedTo(client, id);
    expect({
        value: Valued.parse(await client.$row(client.$database, preference, id)).value,
        failures: failures(),
    }).toEqual({ value: "light", failures: [] });
});

test("read universe rows through a room", async () => {
    // replicate alice's person and the room's preferences on her device
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const storage = await TestDatabase.create(DeviceReplica.tables({ person, preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, "test", { person, preference });
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { person, preference },
        scope: roomId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.replicaConnection(roomId),
    });

    // follow her person through the room until it arrives
    const loops = new TaskGroup();
    loops.run((signal) => client.$run(signal));
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        await loops.close();
        await client.$close();
    });
    const live = client.person
        .findMany({ scope: EVERY_SCOPE, where: { id: personId } })
        .subscribe();
    await live.ready;

    // read the person row the room's replica holds
    const rows = await live.read();
    expect({ ids: rows.map((row) => row.id), failures: failures() }).toEqual({
        ids: [personId],
        failures: [],
    });
});

test("read one's own universe row", async () => {
    // replicate alice's person on her device, through a client of her person's scope at its home
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const storage = await TestDatabase.create(DeviceReplica.tables({ person, preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, "test", { person, preference });
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { person, preference },
        scope: personId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.homeConnection(personId),
    });

    // follow her person until it arrives
    const loops = new TaskGroup();
    loops.run((signal) => client.$run(signal));
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        await loops.close();
        await client.$close();
    });
    const live = client.person
        .findMany({ scope: EVERY_SCOPE, where: { id: personId } })
        .subscribe();
    await live.ready;

    // read the person row her home stores
    const rows = await live.read();
    expect({ ids: rows.map((row) => row.id), failures: failures() }).toEqual({
        ids: [personId],
        failures: [],
    });
});

test("read rows in every scope", async () => {
    // open alice's device in the room
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const storage = await TestDatabase.create(DeviceReplica.tables({ person, preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, "test", { person, preference });
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { person, preference },
        scope: roomId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.replicaConnection(roomId),
    });
    onTestFinished(() => client.$close());

    // replicate a preference of the room and one of another person
    const row = (scope: string, name: string) =>
        Table.completeRow(
            preference.table,
            Table.values(preference.table, {
                id: preference.generateId(world),
                scope,
                name,
                value: "on",
                createdAt: 1,
                updatedAt: 1,
            }),
        );
    await storage.database.transaction((transaction) =>
        transaction.log.asReplica(() =>
            transaction
                .insert(preference.table)
                .values([row(roomId, "room"), row(otherPersonId, "other")])
                .execute(),
        ),
    );

    // read the room's preferences and every scope's
    const names = async (scope?: typeof EVERY_SCOPE) => {
        const live = client.preference
            .findMany({ orderBy: { name: "asc" }, ...(scope === undefined ? {} : { scope }) })
            .subscribe();
        const rows = await live.read();
        await live.close();

        return rows.map((each) => each.name);
    };
    expect({ room: await names(), every: await names(EVERY_SCOPE) }).toEqual({
        room: ["room"],
        every: ["other", "room"],
    });
});

test("refuse an unknown read option in the type", () => {
    type Input = FindInput<typeof preference, typeof preference, { unknown: true }>;
    expectTypeOf<Input["unknown"]>().toEqualTypeOf<never>();
});

test("push ancestor rows to early subscribers", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // subscribe alice's client of her room before the room follows its chain
    const served = await serveHomes(world, { isFollowing: false });
    const opening = openRoom(world, served);
    await served.follow();
    const { client, failures } = await opening;

    // write her theme at her person's home, an ancestor of the room
    const id = await setTheme(served.home, "light");

    // receive the theme through the room's stream once the room learned its chain
    await replicatedTo(client, id);
    expect({
        value: Valued.parse(await client.$row(client.$database, preference, id)).value,
        failures: failures(),
    }).toEqual({ value: "light", failures: [] });
});

test("wait for an outside home commit", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // commit a person outside the room's chain at home
    const served = await serveHomes(world);
    await served.homeDatabase.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: otherPersonId,
                        scope: Scope.universe.id,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );
    const head = await served.homeDatabase.log.position();

    // wait through the room's store for the home's head, far within the feed's heartbeat
    await served.replica.wait(
        { scope: personId, ...head },
        world.clock.timeout(CONFIRM_MILLISECONDS),
    );
});

test("wait for a watermark elsewhere", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // take the head of the room's store, whose room row a replica of the home stores
    const served = await serveHomes(world);
    const head = await served.replica.database.log.position();

    // arrive at it on the store's log, far within the feed's heartbeat
    await served.replica.wait(
        { scope: roomId, ...head },
        world.clock.timeout(CONFIRM_MILLISECONDS),
    );
});

test("end a late watermark wait with the caller's abort", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // take a position past the home's head, which the room's replica never arrives at
    const served = await serveHomes(world);
    const head = await served.homeDatabase.log.position();
    const late = { scope: personId, ...head, sequence: head.sequence + 1 };

    // end the wait with the caller's reason rather than refuse the replica as late
    const reason = new Error("the caller stopped");
    await expect(served.replica.waitWatermarks([late], AbortSignal.abort(reason))).rejects.toBe(
        reason,
    );
});

test("enter a scope after its chain", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the person's preferences through a store of the universe over the home's database
    const served = await serveHomes(world);
    const universal = new ObjectStore({
        chain: async () => undefined,
        environment: served.home.environment,
        principal: Scope.universe,
        partitions: [personId],
        servers: serversOf([preference]),
        policies: [person, room],
        callKey: testCallKey,
        events: await testEvents(served.homeDatabase, world),
        origin: { package: preference.package },
    });
    await using universalServed = TestObjectStore.serve(universal);

    // write alice's theme in her person's scope, keeping the watermark the write answers
    const bookmark = new Bookmark();
    const client = ObjectCollection.http(
        preferences,
        {
            ...universalServed
                .as(principal.user.reference("universe", users.alice))
                .endpoint(preferences),
            bookmark,
        },
        world,
    );
    const { id } = await client.preference.create({
        scope: personId,
        name: "theme",
        value: "dark",
    });

    // enter the room with the write's watermark, finding the theme in its replica as soon as the entry returns
    await served.replica.enter(
        userContext(users.alice, roomId, { environment: world, bookmark }),
        roomId,
        false,
    );
    const replicated = await served.replica.database
        .select({ id: preference.table.id })
        .from(preference.table)
        .where(eq(preference.table.id, id));
    expect({ scopes: bookmark.watermarks.map((each) => each.scope), replicated }).toEqual({
        scopes: [personId],
        replicated: [{ id }],
    });
});

/** Describe the refusal of a scope outside the request's scope. */
function outsideRequest(scope: string): readonly string[] {
    return [
        "NOT_FOUND",
        "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
        `scope '${scope}' in the request's scope not found`,
    ];
}

test("read ancestors without writing", async () => {
    // serve the room in its person's scope, and call it as alice bound to the room
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const context = userContext(users.alice, roomId, {
        environment: world,
        bookmark: new Bookmark(),
    });

    // enter the person's scope above the room to read and to write, and another person's to read
    expect([
        await refusal(served.replica.enter(context, personId, false)),
        await refusal(served.replica.enter(context, personId, true)),
        await refusal(served.replica.enter(context, otherPersonId, false)),
    ]).toEqual(["done", outsideRequest(personId), outsideRequest(otherPersonId)]);
});

test("read alone without writing", async () => {
    // call the room as alice with a read-only credential
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const context = userContext(users.alice, roomId, { environment: world, access: "read" });

    // enter the room to read and to write
    expect([
        await refusal(served.replica.enter(context, roomId, false)),
        await refusal(served.replica.enter(context, roomId, true)),
    ]).toEqual([
        "done",
        [
            "FORBIDDEN",
            "WRITE_DENIED",
            `write to scope '${roomId}' is forbidden: the caller's credential reads alone`,
        ],
    ]);
});

test("enter past outside watermarks", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // observe a position far ahead in a person's scope the room's chain lacks
    const served = await serveHomes(world);
    const head = await served.homeDatabase.log.position();
    const bookmark = new Bookmark();
    bookmark.observe({ scope: otherPersonId, ...head, sequence: head.sequence + 1000 });

    // enter the room without waiting for the other person's scope
    const entered = await served.replica
        .enter(userContext(users.alice, roomId, { environment: world, bookmark }), roomId, false)
        .then(() => "entered");
    expect(entered).toBe("entered");
});

test("refuse writes to two homes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // change alice's theme at her person's home and create a preference in her room at once
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client } = await openRoom(world, served);
    await replicatedTo(client, id);
    const submitted = client.$mutation(async (mutation) => {
        await mutation.collection(preference).update({ id, value: "dark" });
        await mutation.collection(preference).create({ name: "font", value: "serif" });
    });

    expect(await refusal(submitted.predicted)).toEqual([
        "BAD_REQUEST",
        "HOMES_INVALID",
        `mutation is invalid: a mutation must change rows of one home, but its calls change rows of '${personId}' and '${roomId}'`,
    ]);
});

test("send changes to a home while another one fails, reporting that one once", async () => {
    // write to alice's person's home, which fails every push, then to her room, which answers
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    let isAway = true;
    const { client } = await openRoom(world, served, {
        block: (home) => {
            if (isAway && home === personId) {
                throw Failure.error(Failure.http("NOT_FOUND", "the home is away"));
            }
        },
    });
    await replicatedTo(client, id);
    const theme = client.preference.update({ id, value: "dark" });
    await theme.predicted;
    const [, answer] = await simulation.wait(
        refusal(client.preference.create({ name: "font", value: "serif" })),
    );

    // go on failing for more than an hour, with five attempts after it
    await simulation.wait(world.clock.sleep(65 * 60_000, new AbortController().signal));
    const { value: sync } = client.$sync;
    const { failing } = sync.push;

    // let it answer, and take what the world captured
    isAway = false;
    await simulation.wait(theme);
    const messages = worldTelemetry(world)
        .take()
        .map(({ message }) => message);

    expect({
        theme: await homeTheme(served.homeDatabase, id),
        answer,
        waiting: ObjectSync.waiting(sync),
        failing: failing?.error.message,
        reported: messages.filter((message) => message !== "the home is away"),
    }).toEqual({
        theme: "dark",
        answer: "REPLICA_BLOCKED",
        waiting: 1,
        failing: "the home is away",
        reported: [`the changes for '${personId}' are blocked: the home is away`],
    });
});

test.each([
    { failure: Failure.http("NOT_FOUND", "the home is away"), level: "ERROR" },
    {
        failure: {
            ...Failure.http("UNAUTHORIZED", "the session ended"),
            reason: "SESSION_UNAUTHENTICATED",
        },
        level: "WARN",
    },
])("log failed pushes and the recovery as $level", async ({ failure, level }) => {
    // fail every push of a change for more than an hour
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    let isFailing = true;
    const { client } = await openRoom(world, served, {
        block: (home) => {
            if (isFailing && home === personId) {
                throw Failure.error(failure);
            }
        },
    });
    await replicatedTo(client, id);
    const theme = client.preference.update({ id, value: "dark" });
    await theme.predicted;
    await simulation.wait(world.clock.sleep(65 * 60_000, new AbortController().signal));

    // answer it, and read the warning, the report and the recovery
    isFailing = false;
    await simulation.wait(theme);
    const telemetry = worldTelemetry(world);
    const logged = telemetry
        .records()
        .filter(({ event }) => event === "exception" || event === "destack.outbox.recovered")
        .map(({ severity, attributes }) => [severity, attributes["exception.message"]]);
    telemetry.take();

    expect(logged).toEqual([
        ["WARN", failure.message],
        [level, `the changes for '${personId}' are blocked: ${failure.message}`],
        ["INFO", undefined],
    ]);
});

test("send undo of enclosing writes home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // switch alice's theme to dark through her room's client, then undo it
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client, failures } = await openRoom(world, served);
    await replicatedTo(client, id);
    await client.preference.update({ id, value: "dark" });
    await client.$undoStack.undo();
    await settled(client);

    // run the undo at the person's home as well
    expect({
        home: await homeTheme(served.homeDatabase, id),
        replicated: Valued.parse(await client.$row(client.$database, preference, id)).value,
        writes: served.writes.filter(
            (write) => !write.endsWith("/store/stream") && !write.endsWith("/store/caller"),
        ),
        failures: failures(),
    }).toEqual({
        home: "light",
        replicated: "light",
        writes: [
            "home /store/push",
            "replica /store/watermark",
            "home /store/push",
            "replica /store/watermark",
        ],
        failures: [],
    });
});

test("reread after a one-shot read", async () => {
    // replicate the room's preferences on alice's device, with her theme at her person's home
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const { client, failures } = await openRoom(world, served);
    const id = await setTheme(served.home, "dark");

    // wait through one live query until the theme arrives
    const live = client.preference.findFirst({ where: { id } }).subscribe();
    await live.ready;
    await waitFor(client, async () => (await live.read()) !== undefined);
    await live.close();

    // read it once at a time, each read following the query again right after the last unfollowed it
    const values: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
        values.push((await client.preference.findFirst({ where: { id } }))?.value);
    }

    expect({ values, failures: failures() }).toEqual({
        values: ["dark", "dark", "dark", "dark"],
        failures: [],
    });
});

/** The connection URL of the machine the space moves from. */
const SOURCE_URL = "wss://source.test/store/connect";

/** The connection URL of the machine the space moves to. */
const TARGET_URL = "wss://target.test/store/connect";

/** A labelled marker of a space, whose label stays editable while the space moves. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
        scope: space,
        fields: { label: field.string() },
        access: { moving: ["write"] },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ fields: ["label"] }),
    }),
);

test("forward writes to a moved scope", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the space on its source and on the machine it moves to, and fence the source
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const source = await serveNotes({ simulation, node: "source" });
    const target = await serveNotes({ simulation, node: "target" });
    const { clock, environment } = source;
    const moved = Identifier.create("machine", world);
    await source.database.commit((transaction) =>
        Scope.fence(transaction, spaceId, moved, clock.now()),
    );

    // push through the source, reconnecting to the machine its refusal refers to
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    const machines: string[] = [];
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: ObjectConnection.open({
            scope: spaceId,
            url: SOURCE_URL,
            authorize: source.authorize(users.alice),
            machine: (machine) => {
                machines.push(machine);

                return TARGET_URL;
            },
            network: {
                ...source.network(users.alice),
                websocket: (url, protocols) =>
                    (url === TARGET_URL ? target : source)
                        .network(users.alice)
                        .websocket(url, protocols),
            },
            environment,
        }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // confirm the note only on the new machine, without a captured failure
    await client.note.create({ title: "Ideas" });
    expect([
        machines,
        worldTelemetry(environment).exceptions(),
        await titles(source.database),
        await titles(target.database),
    ]).toEqual([[moved], [], [], ["Ideas"]]);
});

test("follow a moved scope separately", async () => {
    // serve the space on its source and on the machine it moves to, and fence the source
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const source = await serveNotes({ simulation, node: "source" });
    const target = await serveNotes({ simulation, node: "target" });
    const { clock, environment } = source;
    const world = testSimulation().environment("test");
    const moved = Identifier.create("machine", world);
    await source.database.commit((transaction) =>
        Scope.fence(transaction, spaceId, moved, clock.now()),
    );

    // connect the space and another scope of the origin over one socket, recording each opening
    const opened: string[] = [];
    const connection = ObjectConnection.open({
        scope: spaceId,
        url: SOURCE_URL,
        authorize: source.authorize(users.alice),
        machine: () => TARGET_URL,
        network: {
            ...source.network(users.alice),
            websocket: (url, protocols) => {
                opened.push(url);

                return (url === TARGET_URL ? target : source)
                    .network(users.alice)
                    .websocket(url, protocols);
            },
        },
        environment,
    });
    onTestFinished(() => connection.close("the test finished"));
    const otherScope = Identifier.create("space", world);
    const other = connection.at(otherScope);

    // describe through the other scope, then push the moved space's note, then describe again
    await other.describe(otherScope);
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection,
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    await client.note.create({ title: "Ideas" });
    await other.describe(otherScope);

    // expect one socket at each machine: the other scope stays on the origin's
    expect([opened, await titles(target.database)]).toEqual([[SOURCE_URL, TARGET_URL], ["Ideas"]]);
});

test("allow only moving calls when fenced", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a marker in a space, then fence the space toward another machine
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { marker }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([marker]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: marker.package },
    });
    const mutate = (call: ReturnType<typeof marker.call>) =>
        store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(world),
            calls: [call],
        });
    const [created] = await mutate(marker.call("create", { spaceId, label: "draft" }));
    const { id } = schema.looseObject({ id: schema.string() }).parse(created);
    const moved = Identifier.create("machine", world);
    await database.commit((transaction) =>
        Scope.fence(transaction, spaceId, moved, world.clock.now()),
    );

    // relabel the marker through its moving permission and refuse a new marker with the new machine
    await mutate(marker.call("update", { spaceId, id, label: "final" }));
    expect([
        await refusal(mutate(marker.call("create", { spaceId, label: "late" }))),
        (await database.select({ label: marker.table.label }).from(marker.table)).map(
            (row) => row.label,
        ),
    ]).toEqual([
        ["MISDIRECTED_REQUEST", "SCOPE_MOVED", `space '${spaceId}' moved to '${moved}'`],
        ["final"],
    ]);
});

/** Read the titles of the notes in a database. */
async function titles(database: DatabaseConnection): Promise<string[]> {
    const rows = await database.select({ title: note.table.title }).from(note.table);

    return rows.map((row) => row.title);
}

/** The feed's heartbeat, after which a caught-up stream publishes its position: 10 s. */
const HEARTBEAT_MILLISECONDS = 10_000;

test("share move and sync notes", async () => {
    const { access, connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const bob = connect(users.bob);

    // store a notebook's notes and a loose note private to their owner
    const research = await alice.notebook.create({
        spaceId,
        name: "Research",
    });
    const filed = await alice.note.create({
        spaceId,
        parent: { id: research.id },
        title: "Sources",
    });
    const loose = await alice.note.create({
        spaceId,
        title: "Ideas",
    });
    expect(await bob.note.findMany({ scope: spaceId })).toEqual([]);

    // refuse a grant through both a relation and a role
    expect(
        await refusal(
            access(users.alice).relationship.create({
                object: notebook.reference(spaceId, research.id),
                relation: "editor",
                role: Role.EDITOR,
                subject: principal.user.reference("universe", users.bob),
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "CALL_INVALID",
        "grant is invalid: must have one relation or role, not both",
    ]);

    // refuse a link on a notebook, which is not public
    expect(
        await refusal(
            access(users.alice).relationship.create({
                object: notebook.reference(spaceId, research.id),
                role: Role.VIEWER,
                subject: anyone.reference("*", "*"),
                isLink: true,
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "WILDCARD_ROLE_INVALID",
        "role binding is invalid: only a share role on a public type binds to a wildcard",
    ]);

    // share the notebook: its notes follow, loose notes stay private
    await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, research.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    const listTitles = async () =>
        (await bob.note.findMany({ scope: spaceId })).map((item) => item.title).toSorted();
    expect(await listTitles()).toEqual(["Sources"]);
    const edited = await bob.note.update({
        spaceId,
        id: filed.id,
        revision: filed.revision,
        text: "Three papers",
    });
    expect(edited.text).toBe("Three papers");
    expect(
        await refusal(
            bob.note.delete({
                spaceId,
                id: filed.id,
                revision: 2,
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'note.manage' is forbidden: user 'universe/${users.bob}' cannot manage note '${spaceId}/${filed.id}'`,
    ]);

    // move a note only as its manager into an editable notebook
    await alice.note.move({
        spaceId,
        id: loose.id,
        revision: loose.revision,
        parent: { id: research.id },
    });
    expect(await listTitles()).toEqual(["Ideas", "Sources"]);
    expect(
        await refusal(
            bob.note.move({
                spaceId,
                id: loose.id,
                revision: 2,
                parent: null,
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'note.manage' is forbidden: user 'universe/${users.bob}' cannot manage note '${spaceId}/${loose.id}'`,
    ]);

    // leave deleted notes restorable from the trash, and refuse changing them there
    await alice.note.delete({
        spaceId,
        id: loose.id,
        revision: 2,
    });
    expect(await listTitles()).toEqual(["Sources"]);
    expect(
        (await alice.note.findMany({ scope: spaceId, deleted: "only" })).map((item) => item.title),
    ).toEqual(["Ideas"]);
    expect(
        await refusal(
            alice.note.update({
                spaceId,
                id: loose.id,
                text: "Late",
            }),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "TRASH_BLOCKED",
        `cannot change note '${loose.id}': in the trash, so call 'restore' first`,
    ]);
    expect(
        await refusal(
            access(users.alice).relationship.create({
                object: note.reference(spaceId, loose.id),
                role: Role.VIEWER,
                subject: principal.user.reference("universe", users.bob),
            }),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "TRASH_BLOCKED",
        `cannot change note '${loose.id}': in the trash, so call 'restore' first`,
    ]);

    // list the trashed note's relationships
    expect(
        await access(users.alice).relationship.findMany({
            scope: spaceId,
            where: { object: note.reference(spaceId, loose.id) },
        }),
    ).toEqual([]);
    await alice.note.restore({
        spaceId,
        id: loose.id,
    });
    expect(await listTitles()).toEqual(["Ideas", "Sources"]);

    // follow the notes on bob's device and write into the shared notebook, predicted at once
    const device = await openDevice(users.bob);
    device.online();
    await device.waitFor(() => device.titles(), ["Ideas", "Sources"]);
    const questions = device.client.note.create({
        parent: { id: research.id },
        title: "Questions",
    });
    expect((await questions.predicted).owner).toEqual(
        principal.user.reference("universe", users.bob),
    );
    expect(await device.titles()).toEqual(["Ideas", "Questions", "Sources"]);
    await questions;
    expect(
        (await alice.note.findMany({ scope: spaceId })).map((item) => item.title).toSorted(),
    ).toEqual(["Ideas", "Questions", "Sources"]);
    expect(device.errors).toEqual([]);
});

test("queue and rebase offline writes", async () => {
    const { access, connect, connection, database, openDevice, environment } = await serveNotes();
    const alice = connect(users.alice);

    // queue a notebook and its first note in one offline mutation
    const device = await openDevice(users.alice);
    const travel = device.client.$mutation(async (mutation) => {
        const book = await mutation.collection(notebook).create({ name: "Travel" });
        const first = await mutation
            .collection(note)
            .create({ parent: { id: book.id }, title: "Packing" });

        return { book, first };
    });
    const { book, first } = await travel.predicted;
    expect(await device.titles()).toEqual(["Packing"]);
    expect(await alice.notebook.findMany({ scope: spaceId })).toEqual([]);

    // retain the queue and the prediction when the device restarts
    const queued = await device.client.$prediction.pending(device.client.$database);
    await device.offline();
    const reconnected = await device.storage.connect(DeviceReplica.tables({ notebook, note }));
    await DeviceReplica.migrate(reconnected, spaceId, { notebook, note });
    const restarted = await DeviceReplica.open({
        environment,
        database: reconnected,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice).at(spaceId),
    });
    expect(await restarted.$prediction.pending(restarted.$database)).toEqual(queued);
    expect(queued.map((mutation) => mutation.calls)).toEqual([
        [
            {
                type: notebook.typeReference,
                method: "create",
                release: notebook.package.version,
                edition: 1,
                input: { name: "Travel", id: book.id, spaceId },
            },
            {
                type: note.typeReference,
                method: "create",
                release: note.package.version,
                edition: 1,
                input: {
                    parent: { id: book.id },
                    title: "Packing",
                    id: first.id,
                    spaceId,
                },
            },
        ],
    ]);
    await reconnected.close();

    // execute the batch on the server once online, and confirm it through the replica
    device.online();
    await travel;
    expect((await alice.notebook.get({ scope: spaceId, id: book.id })).name).toBe("Travel");
    expect(await device.titles()).toEqual(["Packing"]);

    // rebase a predicted title onto a text change another device made meanwhile
    const [listed] = await alice.note.findMany({ scope: spaceId });
    const packing = present(listed, "the packing note");
    await device.offline();
    const retitled = device.client.note.update({ id: packing.id, title: "Luggage" });
    await retitled.predicted;
    await alice.note.update({
        spaceId,
        id: packing.id,
        text: "passport, charger",
    });
    device.follow();
    const local = async () => {
        const [row] = await device.client.$database.select().from(note.table);
        const { title, text } = present(row, "the local note");

        return [title, text];
    };
    await device.waitFor(local, ["Luggage", "passport, charger"]);

    // push the new title beside the other device's text
    device.push();
    await retitled;
    expect(await local()).toEqual(["Luggage", "passport, charger"]);
    const stored = await alice.note.get({ scope: spaceId, id: packing.id });
    expect([stored.title, stored.text]).toEqual(["Luggage", "passport, charger"]);

    // refuse a batch the server forbids as a whole, and revert both of its predictions
    const bob = await openDevice(users.bob);
    await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, book.id),
        role: Role.VIEWER,
        subject: principal.user.reference("universe", users.bob),
    });
    bob.online();
    await bob.waitFor(() => bob.titles(), ["Luggage"]);
    const intrusion = bob.client.$mutation(async (mutation) => {
        await mutation.collection(notebook).create({ name: "Mine" });
        await mutation.collection(note).create({ parent: { id: book.id }, title: "Graffiti" });
    });
    await intrusion.predicted;
    expect(await refusal(intrusion)).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'notebook.write' is forbidden: user 'universe/${users.bob}' cannot write notebook '${spaceId}/${book.id}'`,
    ]);
    expect(await bob.titles()).toEqual(["Luggage"]);
    expect(
        (await bob.client.$database.select({ name: notebook.table.name }).from(notebook.table)).map(
            (row) => row.name,
        ),
    ).toEqual(["Travel"]);
    expect((await alice.notebook.findMany({ scope: spaceId })).map((item) => item.name)).toEqual([
        "Travel",
    ]);
    expect([device.errors, bob.errors]).toEqual([[], []]);

    // push again a note the server confirmed and lost when its database was restored
    await device.offline();
    device.push();
    const lost = device.client.note.create({ parent: { id: book.id }, title: "Tickets" });
    const { id: lostId } = await lost.predicted;
    await expect.poll(() => device.client.$prediction.pending(device.client.$database)).toEqual([]);
    await database.transaction(
        async (transaction) =>
            await transaction.delete(note.table).where(eq(note.table.id, lostId)),
    );
    const { clock } = database.state.environment;
    await database.log.compact(clock.now() + 1, clock.now());
    await database.log.renew();
    device.follow();
    await lost;
    expect((await alice.note.get({ scope: spaceId, id: lostId })).title).toBe("Tickets");
    expect(await device.titles()).toEqual(["Luggage", "Tickets"]);
    expect(device.errors).toEqual([]);
});

/** Read the title of the first note a query shows and whether its home answered. */
async function firstTitle(
    live: Subscription<{ readonly title: string }>,
): Promise<readonly [string, boolean] | undefined> {
    const signal = AbortSignal.timeout(1000);
    for await (const { value, isComplete } of Subscription.watch(live, signal)) {
        await live.close();

        return [value.title, isComplete];
    }

    return undefined;
}

test("get an object the device has before its home answers", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const parent = parentOf(travel.id);
    const packing = await alice.note.create({ spaceId, parent, title: "Packing" });

    // replicate every note with its notebook, then go offline
    const device = await openDevice(users.alice, []);
    const every = device.client.note.findMany({ with: { parent: true } }).subscribe();
    device.online();
    await every.ready;
    await device.offline();

    // get the note alone and with its notebook
    const reference = { scope: spaceId, id: packing.id };
    const alone = await firstTitle(device.client.note.get(reference).subscribe());
    const related = await firstTitle(
        device.client.note.get(reference, { with: { parent: true } }).subscribe(),
    );
    await every.close();

    expect({ alone, related }).toEqual({ alone: ["Packing", false], related: ["Packing", false] });
});

test("read a narrower query offline through the followed query that contains it", async () => {
    const { connect, openDevice, simulation } = await serveNotes();
    simulation.telemetry.level = "debug";
    const alice = connect(users.alice);
    const containments = () =>
        simulation.telemetry.logs
            .filter((record) => record.eventName === "destack.query.containment")
            .map((record) => record.attributes);

    // file notes into two notebooks
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const work = await alice.notebook.create({ spaceId, name: "Work" });
    await alice.note.create({ spaceId, parent: parentOf(travel.id), title: "Packing" });
    await alice.note.create({ spaceId, parent: parentOf(work.id), title: "Plan" });

    // replicate every note with its notebook, then go offline
    const device = await openDevice(users.alice, []);
    const every = device.client.note.findMany({ with: { parent: true } }).subscribe();
    device.online();
    await every.ready;
    await device.offline();

    // read the travel notes with their notebooks through every note's follow
    const travelNotes = device.client.note
        .findMany({ where: { parent: { id: travel.id } }, with: { parent: true } })
        .subscribe();
    await travelNotes.ready;
    const read = (await travelNotes.read()).map((each) => [each.title, each.parent?.name]);

    // count the notes per notebook through every note's follow, measured from the device's rows
    const counted = device.client.note
        .aggregate({ groupBy: ["parent"], values: { notes: { function: "count" } } })
        .subscribe();
    await counted.ready;
    const counts = (await counted.read())
        .map((group) => [group.group, group.values.notes])
        .toSorted(byText);

    // read the work notes, decided through a relation the source does not measure for every note
    const named = device.client.note
        .findMany({ where: { parent: { name: "Work" } }, with: { parent: true } })
        .subscribe();
    await expect.poll(() => containments().length).toBe(4);

    // expect the contained reads whole offline, and the read through a relation on its own shape
    await Promise.all([travelNotes.close(), counted.close(), named.close(), every.close()]);
    expect([
        read,
        counts,
        containments().map((attributes) => attributes?.["destack.query.containment"]),
    ]).toEqual([
        [["Packing", "Travel"]],
        [travel.id, work.id]
            .map((id) => [{ parent: notebook.reference(spaceId, id) }, 1])
            .toSorted(byText),
        ["own", "contained", "contained", "relation"],
    ]);
});

test("replicate subscribed queries only", async () => {
    const { connect, openDevice, simulation } = await serveNotes();
    const alice = connect(users.alice);

    // file notes into two notebooks
    const notebookNamed = (name: string) => alice.notebook.create({ spaceId, name });
    const noteIn = (parentId: string, title: string) =>
        alice.note.create({
            spaceId,
            parent: { id: schema.identifier("notebook").parse(parentId) },
            title,
        });
    const travel = await notebookNamed("Travel");
    const work = await notebookNamed("Work");
    await noteIn(travel.id, "Packing");
    const plan = await noteIn(work.id, "Plan");

    // replicate the travel notes and the notebook they belong to, nothing of work
    const device = await openDevice(users.alice, []);
    const travelNotes = device.client.note
        .findMany({ where: { parent: { id: travel.id } }, with: { parent: true } })
        .subscribe();
    device.online();
    await travelNotes.ready;
    const books = async () =>
        (await device.client.$database.select({ name: notebook.table.name }).from(notebook.table))
            .map((row) => row.name)
            .toSorted();
    expect([await device.titles(), await books()]).toEqual([["Packing"], ["Travel"]]);

    // take a note in when it moves into travel and let it go when it moves out
    await alice.note.move({
        spaceId,
        id: plan.id,
        parent: { id: travel.id },
    });
    await device.waitFor(() => device.titles(), ["Packing", "Plan"]);
    await alice.note.move({
        spaceId,
        id: plan.id,
        parent: { id: work.id },
    });
    await device.waitFor(() => device.titles(), ["Packing"]);

    // add the work notebook with its notes, and let travel go after its time to live
    const workBook = device.client.notebook
        .findMany({ where: { name: "Work" }, with: { notes: true } })
        .subscribe();
    await workBook.ready;
    expect([await device.titles(), await books()]).toEqual([
        ["Packing", "Plan"],
        ["Travel", "Work"],
    ]);
    await travelNotes.close();
    await simulation.sleep(Duration.milliseconds(QUERY_TTL));
    await device.waitFor(() => device.titles(), ["Plan"]);
    expect(await books()).toEqual(["Work"]);

    // resume from the recorded queries after a restart, without starting over
    await device.offline();
    device.online();
    await device.waitFor(() => device.titles(), ["Plan"]);
    expect(device.errors).toEqual([]);
});

test("keep a query's rows through a search over their types", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    await alice.note.create({ spaceId, parent: { id: travel.id }, title: "Packing" });

    // follow the travel notes with their notebook
    const device = await openDevice(users.alice, []);
    const notes = device.client.note
        .findMany({ where: { parent: { id: travel.id } }, with: { parent: true } })
        .subscribe();
    onTestFinished(() => notes.close());
    device.online();
    await notes.ready;
    const parents = async () => (await notes.read()).map((row) => row.parent?.name ?? null);
    const before = await parents();

    // search the notebooks once, then stop
    const followed = async () => (await device.client.$inspect()).followed;
    const following = await followed();
    const searching = [];
    for (const type of [notebook, note]) {
        const searched = device.client.$search("", { types: [type], limit: 5 });
        await searched.read();
        const { length } = await followed();
        searching.push([type.isSearchable, length - following.length]);
        await searched.close();
    }

    // expect the same rows, and a follow of the type alone that the home does not index
    expect([before, await parents()]).toEqual([["Travel"], ["Travel"]]);
    expect(searching).toEqual([
        [true, 0],
        [false, 1],
    ]);
});

test("search objects at their home that the device lacks", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Travel" });

    // search a device that follows nothing, finding the notebook at its home once indexed
    const device = await openDevice(users.alice, []);
    device.online();
    await expect.poll(() => device.client.$sync.value.connection.status).toBe("online");
    const found = async () => {
        const searched = device.client.$search("travel", { types: [notebook], limit: 5 });
        const { hits } = await searched.read();
        await searched.close();

        return hits.map((hit) => [hit.reference.type, hit.row["name"]]);
    };
    await expect.poll(found).toEqual([["notebook", "Travel"]]);

    // expect no complete result before the home answers
    const searched = device.client.$search("travel", { types: [notebook], limit: 5 });
    const complete: number[] = [];
    for await (const { value, isComplete } of Subscription.watch(
        searched,
        new AbortController().signal,
    )) {
        if (isComplete) {
            complete.push(value.hits.length);
            break;
        }
    }
    await searched.close();
    expect(complete).toEqual([1]);
});

test("complete a search of no type the device matches", async () => {
    // search the device by a field its type lacks, which ends its own read at once
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice, []);
    device.online();
    await expect.poll(() => device.client.$sync.value.connection.status).toBe("online");
    const searched = device.client.$search("travel", {
        types: [notebook],
        where: { words: 3 },
        limit: 5,
    });
    onTestFinished(() => searched.close());

    // expect the home's answer to complete it
    const snapshots: [number, boolean][] = [];
    for await (const { value, isComplete } of Subscription.watch(
        searched,
        new AbortController().signal,
    )) {
        snapshots.push([value.hits.length, isComplete]);
    }
    expect(snapshots).toEqual([
        [0, false],
        [0, true],
    ]);
});

test("follow a rollup as its related objects change", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const device = await openDevice(users.alice);
    device.follow();
    await device.waitFor(
        async () => device.client.$database.select({ id: notebook.table.id }).from(notebook.table),
        [{ id: travel.id }],
    );

    // follow the notebooks live, then add a note to one
    const live = device.client.notebook.findMany().subscribe();
    const closing = new AbortController();
    onTestFinished(async () => {
        closing.abort();
        await live.close();
    });
    const values = Subscription.watch(live, closing.signal);
    const counts = async () => {
        const next = await values.next();

        return next.done === true ? [] : next.value.value.map((row) => row.noteCount);
    };
    const before = await counts();
    await device.client.note.create({ parent: { id: travel.id }, title: "Packing" }).predicted;
    const after = await counts();

    expect([before, after]).toEqual([[0], [1]]);
});

test("filter by a rollup on a device as its related objects change", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    await alice.notebook.create({ spaceId, name: "Work" });
    const device = await openDevice(users.alice);
    device.follow();
    await device.waitFor(
        async () => (await device.client.$database.select().from(notebook.table)).length,
        2,
    );

    // follow the notebooks with notes, then add a note to one
    const filled = device.client.notebook.findMany({ where: { noteCount: { gt: 0 } } }).subscribe();
    await filled.ready;
    const names = async () => (await filled.read()).map((row) => row.name);
    const before = await names();
    await device.client.note.create({ parent: { id: travel.id }, title: "Packing" }).predicted;
    const after = await names();
    await filled.close();

    expect([before, after]).toEqual([[], ["Travel"]]);
});

test("read rollups as they stood at a log position", async () => {
    const { connect, procedures, database } = await serveNotes();
    const alice = connect(users.alice);
    const api = procedures(users.alice);

    // file a note, mark the position, then file a longer one
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const parent = { id: travel.id };
    await alice.note.create({ spaceId, parent, title: "Packing", words: 3 });
    const at = await database.log.position();
    await alice.note.create({ spaceId, parent, title: "Tickets", words: 4 });

    // rename the notebook, then read its name and notes as of the mark and as they are
    const read = async (view: { readonly at?: typeof at }) => {
        const row = await api.notebook.get({ spaceId, id: travel.id, ...view });

        return [row.name, row.noteCount];
    };
    await alice.notebook.update({ spaceId, id: travel.id, name: "Trips" });
    const list = async (view: { readonly at?: typeof at }) =>
        (await api.notebook.list({ spaceId, ...view })).items.map((row) => [
            row.name,
            row.noteCount,
        ]);
    expect([await read({ at }), await read({}), await list({ at }), await list({})]).toEqual([
        ["Travel", 1],
        ["Trips", 2],
        [["Travel", 1]],
        [["Trips", 2]],
    ]);
});

test("read notes as they stood at a log position", async () => {
    // write two notes, mark the position, then rename and trash one
    const { connect, openDevice, database } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const parent = { id: travel.id };
    const created = await alice.note.create({ spaceId, parent, title: "Packing" });
    await alice.note.create({ spaceId, parent, title: "Visa" });
    const at = await database.log.position();
    await alice.note.update({ spaceId, id: created.id, title: "Tickets" });
    await alice.note.delete({ spaceId, id: created.id });

    // read it in its scope through a device's source, then in every scope
    const device = await openDevice(users.alice);
    const past = ObjectCollection.of(ObjectSource.at(device.client.$source, at), note, () =>
        device.client.$context(),
    );
    const { id } = created;
    const inScope = await past.get({ scope: spaceId, id });
    const inEvery = await past.get({ id });
    expect([inScope.title, inEvery.title]).toEqual(["Packing", "Packing"]);

    // read as many notes as a query limits
    const limited = await Promise.all(
        [1, 2].map(async (limit) =>
            (await past.findMany({ orderBy: { title: "asc" }, limit })).map(({ title }) => title),
        ),
    );
    expect(limited).toEqual([["Packing"], ["Packing", "Visa"]]);
});

test("count notes predictively", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({
        spaceId,
        name: "Travel",
    });
    expect((await alice.notebook.get({ scope: spaceId, id: travel.id })).noteCount).toBe(0);

    // predict the count of a note created offline, before the server has it
    const device = await openDevice(users.alice);
    device.follow();
    await device.waitFor(
        async () => device.client.$database.select({ id: notebook.table.id }).from(notebook.table),
        [{ id: travel.id }],
    );
    const created = device.client.note.create({ parent: { id: travel.id }, title: "Packing" });
    const { id } = await created.predicted;
    const book = device.client.notebook.get({ id: travel.id }).subscribe();
    await book.ready;
    const count = async () => (await book.read()).noteCount;
    expect([
        await count(),
        (await alice.notebook.get({ scope: spaceId, id: travel.id })).noteCount,
    ]).toEqual([1, 0]);

    // take the server's count after it executes the note, excluding trashed notes
    device.push();
    await created;
    expect([
        await count(),
        (await alice.notebook.get({ scope: spaceId, id: travel.id })).noteCount,
    ]).toEqual([1, 1]);
    await alice.note.delete({ spaceId, id });
    expect((await alice.notebook.get({ scope: spaceId, id: travel.id })).noteCount).toBe(0);
    await device.waitFor(count, 0);
    await book.close();
    expect(device.errors).toEqual([]);
});

test.each([
    { name: "a relative time", where: { updatedAt: { lte: now } }, count: 1 },
    { name: "a later time", where: { updatedAt: { gt: now.plus({ days: 1 }) } }, count: 0 },
    { name: "the trash", phase: "trashed", count: 1 },
] as const)("count notes by $name", async ({ count, name: _name, ...options }) => {
    // write two notes and trash one
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const parent = { id: travel.id };
    await alice.note.create({ spaceId, parent, title: "Packing" });
    const { id } = await alice.note.create({ spaceId, parent, title: "Tickets" });
    await alice.note.delete({ spaceId, id });

    // read them on a device
    const device = await openDevice(users.alice);
    device.follow();
    await device.waitFor(
        async () => device.client.$database.select({ id: notebook.table.id }).from(notebook.table),
        [{ id: travel.id }],
    );

    // count them as a group and as a layout's total
    const values = { count: { function: "count" } } as const;
    const layout = present(note.layouts[0], "the first layout of notes");
    const groups = await device.client.note.aggregate({ values, ...options });
    const totals = await device.client.note.totals({
        layout: { ...layout, groupBy: [], totals: values },
        ...options,
    });
    expect([groups[0]?.values.count ?? 0, totals.of()?.["count"] ?? 0]).toEqual([count, count]);
    expect(device.errors).toEqual([]);
});

test("count notebooks by their notes", async () => {
    // write two notebooks with notes and one without
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const create = (name: string) => alice.notebook.create({ spaceId, name });
    const travel = await create("Travel");
    const work = await create("Work");
    const empty = await create("Empty");
    const file = (parentId: typeof travel.id) =>
        alice.note.create({ spaceId, parent: { id: parentId }, title: "Plan" });
    const { id } = await file(work.id);
    await file(travel.id);
    await file(travel.id);

    // read the objects on a device
    const device = await openDevice(users.alice);
    device.follow();
    await device.waitFor(
        async () => (await device.client.notebook.findMany({})).map((each) => each.id).toSorted(),
        [travel.id, work.id, empty.id].toSorted(),
    );

    // count the same notebooks on the server and on the device
    const values = { count: { function: "count" } } as const;
    const where = { noteCount: { gt: 0 } } as const;
    const layout = present(notebook.layouts[0], "the first layout of notebooks");
    const read = async () => {
        const totals = await device.client.notebook.totals({
            layout: { ...layout, groupBy: [], totals: values },
            where,
        });
        const groups = await alice.notebook.aggregate({ scope: spaceId, values, where });
        const here = await device.client.notebook.aggregate({ values, where });

        return [groups[0]?.values.count, here[0]?.values.count, totals.of()?.["count"]];
    };
    expect(await read()).toEqual([2, 2, 2]);

    // delete the only note of one
    await alice.note.delete({ spaceId, id });
    await device.waitFor(read, [1, 1, 1]);
    expect(device.errors).toEqual([]);
});

test("count notes by day within access", async () => {
    // write a note a day in a notebook bob views, and one in another
    const simulation = testSimulation();
    const { connect, access, openDevice } = await serveNotes({ simulation });
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const work = await alice.notebook.create({ spaceId, name: "Work" });
    await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, travel.id),
        role: Role.VIEWER,
        subject: principal.user.reference("universe", users.bob),
    });
    const createdAt: number[] = [];
    for (const title of ["Packing", "Tickets", "Hotel"]) {
        const written = await alice.note.create({ spaceId, parent: { id: travel.id }, title });
        await alice.note.create({ spaceId, parent: { id: work.id }, title });
        createdAt.push(written.createdAt);
        await simulation.sleep(Duration.milliseconds({ days: 1 }));
    }

    // count from the second day on, for each reader
    const starts = createdAt.slice(1);
    const layout = present(note.layouts[0], "the first layout of notes");
    const counts = async (user: typeof users.alice) => {
        const device = await openDevice(user);
        device.online();
        const query = device.client.note.countBy({ layout, name: "createdAt", starts });
        const live = query.subscribe();
        await live.ready;

        return { live, read: async () => [...(await live.read()).entries()].toSorted(byStart) };
    };
    const [all, seen] = [await counts(users.alice), await counts(users.bob)];
    const [second = 0, third = 0] = starts;
    expect([await all.read(), await seen.read()]).toEqual([
        [
            [second, 2],
            [third, 2],
        ],
        [
            [second, 1],
            [third, 1],
        ],
    ]);

    // count a later note on the last day
    await alice.note.create({ spaceId, parent: { id: travel.id }, title: "Museum" });
    await expect.poll(seen.read).toEqual([
        [second, 1],
        [third, 2],
    ]);
    await Promise.all([all.live.close(), seen.live.close()]);
});

test("share a device between tabs", async () => {
    const simulation = testSimulation();
    const { connect, connection } = await serveNotes({ simulation, node: "browser" });
    const alice = connect(users.alice);

    // share one browser's locks, channel and device worker between tabs
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.alice);
    const device = principal.device.reference("universe", "device-browser");
    let served: BrowserDevice | undefined;
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device,
        remote: (scope: string) => connection(users.alice).at(scope),
        environment,
        served: (opened) => {
            served = opened;
        },
    });
    const open = () =>
        ChannelReplica.open({
            package: import.meta.destack.package.id,
            actor: undefined,
            environment,
            name: "notes",
            objects,
            scope: spaceId,
            caller,
            election: openElection(worker, environment),
        });

    // lead the device in the first tab, and share it with the second
    const first = open();
    await first.$ready;
    const second = open();
    await second.$ready;
    await second.notebook.findMany().subscribe().ready;
    await second.note.findMany().subscribe().ready;

    // write through the second tab
    const travel = second.notebook.create({ name: "Travel" });
    const { id } = await travel.predicted;
    await travel;
    expect((await alice.notebook.get({ scope: spaceId, id })).name).toBe("Travel");

    // search through the second tab
    const searched = second.$search(" ", { types: [notebook], limit: 5 });
    const { hits } = await searched.read();
    await searched.close();
    expect(hits.map((hit) => [hit.reference, hit.row["name"]])).toEqual([
        [notebook.reference(spaceId, id), "Travel"],
    ]);

    // read one query twice through the second tab, over one send to the device
    const received = (frame: string) =>
        simulation.telemetry.spans.filter(
            (span) =>
                span.name === "destack.channel.receive" &&
                span.attributes["destack.channel.frame"] === frame,
        ).length;
    const sends = () => received("send");
    const unread = sends();
    const travels = [0, 1].map(() =>
        second.notebook.findMany({ where: { name: "Travel" } }).subscribe(),
    );
    await Promise.all(travels.map((each) => each.ready));
    const sent = sends() - unread;
    await Promise.all(travels.map((each) => each.close()));
    expect(sent).toEqual(1);

    // follow a tab's query at the device while the tab reads it, and unfollow it after its time to live
    const followed = async () =>
        (await present(served, "the served device").client.$inspect()).followed
            .filter((query) => query.expiresAt === null)
            .map((query) => query.name)
            .toSorted();
    const before = await followed();
    const third = open();
    await third.$ready;
    const notes = third.note.findMany({ where: { parent: { name: "Travel" } } }).subscribe();
    await notes.ready;
    const added = (await followed()).filter((name) => !before.includes(name));
    const aborts = received("abort");
    await notes.close();
    await third.$close();
    await expect.poll(() => received("abort")).toBeGreaterThan(aborts);
    await simulation.sleep(Duration.milliseconds(QUERY_TTL));
    const isUnfollowed = async () => (await followed()).every((name) => !added.includes(name));
    await present(served, "the served device").client.$database.log.waitUntil(
        isUnfollowed,
        environment.clock.timeout(5000),
    );

    // expect one more query followed while the tab read it, and it unfollowed once kept
    expect([added.length, await isUnfollowed()]).toEqual([1, true]);

    // find notebooks through a tab with only edits, which adds the notebook type as the device describes it
    const edits = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects: { edit },
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await edits.$ready;
    const isHeld = () => edits.$objects.value.some((type) => type.isTypeOf(notebook.typeReference));
    const wasHeld = isHeld();
    const found = edits.$search(" ", { types: [notebook], limit: 5 });
    const { hits: notebookHits } = await found.read();
    await found.close();
    expect([
        wasHeld,
        notebookHits.map((hit) => [hit.reference.type, hit.row["name"]]),
        isHeld(),
    ]).toEqual([false, [["notebook", "Travel"]], true]);

    // relate the notebooks to the notes that their note count reads
    expect(edits.$relations.missingRollup()).toBeUndefined();
    await edits.$close();

    // hand the device over once the leading tab closes, and go on writing through the second
    await first.$close();
    const packing = second.note.create({ parent: { id: id }, title: "Packing" });
    await packing;
    expect((await alice.note.findMany({ scope: spaceId })).map((item) => item.title)).toEqual([
        "Packing",
    ]);

    await second.$close();
});

test("show the device's connection and waiting changes in a tab", async () => {
    const simulation = testSimulation();
    const { connection } = await serveNotes({ simulation, node: "browser" });

    // serve a device whose pushes wait for a release
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.alice);
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", "device-browser"),
        remote: (scope: string) =>
            holdRemote(connection(users.alice).at(scope), released, new Set(["push"])),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await tab.$ready;
    const seen = async (expected: readonly [string, number]) => {
        await expect
            .poll(() => [tab.$sync.value.connection.status, ObjectSync.waiting(tab.$sync.value)])
            .toEqual(expected);
    };

    // write while the push is held, then release it
    await seen(["online", 0]);
    const travel = tab.notebook.create({ name: "Travel" });
    await travel.predicted;
    await seen(["online", 1]);
    release();
    await travel;
    await seen(["online", 0]);
    await tab.$close();
});

test("tell a predicted duplicate as the home does", async () => {
    // keep one label of each name
    const label = defineObject(
        {
            name: "label",
            plural: "labels",
            title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
            scope: space,
            fields: { name: field.string(), owner: field.reference(principal.user).caller() },
            constraints: { name: { kind: "unique", on: ["name"] } },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ create: method.create() }),
    );
    const { connection } = await serveNotes();
    const environment = testSimulation().environment("device");
    const objects = { label };
    const storage = await TestDatabase.create([], { environment });
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice).at(spaceId),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // create the same one twice offline
    await client.label.create({ name: "Garden" }).predicted;
    const again = client.label.create({ name: "Garden" });
    again.then(undefined, () => undefined);
    await expect(again.predicted).rejects.toThrow(
        ObjectError.of("OBJECT_EXISTS", "'label' with the same 'name' already exists"),
    );
});

test("send a presence once its new object is at the home", async () => {
    // open a device whose push of a creation waits for a release, recording each push
    const { connection } = await serveNotes();
    const environment = testSimulation().environment("device");
    const objects = { notebook, note, presence };
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const remote = connection(users.alice).at(spaceId);
    const pushed: string[] = [];
    const storage = await TestDatabase.create([], { environment });
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: {
            ...holdRemote(remote, released, new Set()),
            push: async (home, { mutations }) => {
                // hold the creation, then answer every call as its home does
                const calls = mutations.flatMap((each) => each.calls);
                if (calls.some((call) => call.type.type === "notebook")) {
                    await released;
                }
                pushed.push(...calls.map((call) => `${call.type.type}.${call.method}`));

                return {
                    outcomes: mutations.map(({ id }) => ({
                        id,
                        outcome: { value: [{ id: "presence-1" }] },
                    })),
                    queued: [],
                    watermark: { scope: home, log: "log", epoch: "epoch", sequence: pushed.length },
                };
            },
        },
    });
    const stopping = new AbortController();
    const pushing = client.$push(stopping.signal).catch(() => undefined);
    onTestFinished(async () => {
        stopping.abort();
        await pushing;
        await client.$close();
        await storage.close();
    });

    // be on a notebook the home has, then on one it does not have yet
    const show = (id: string) =>
        client.presence.set({
            parent: { ...notebook.typeReference, id },
            party: client.$party,
            status: "viewing",
        });
    const travel = await client.notebook.create({ name: "Travel" }).predicted;
    const shown = show(travel.id);
    await show(notebook.generateId(environment));
    expect(pushed).toEqual(["presence.set"]);

    // send the second one after its creation
    release();
    await shown;
    expect(pushed).toEqual(["presence.set", "notebook.create", "presence.set"]);
});

test("fail a tab's reads and writes once its device cannot open", async () => {
    const simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };

    // stand for a device whose worker cannot open its database
    const unavailable = ObjectError.of(
        "DATABASE_UNAVAILABLE",
        "database 'notes' is unavailable: this browser cannot open it: quota exceeded",
    );
    const worker: BrowserTabWorker = () => Promise.reject(unavailable);
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        election: openElection(worker, environment),
    });

    // refuse readiness, reads and later writes with the worker's error
    await expect(tab.$ready).rejects.toBe(unavailable);
    await expect(tab.notebook.findMany()).rejects.toBe(unavailable);
    await expect(tab.notebook.findMany().subscribe().ready).rejects.toBe(unavailable);
    await expect(tab.notebook.create({ name: "Travel" }).predicted).rejects.toBe(unavailable);
    await tab.$close();
});

/** Open a tab over a device in a worker, which follows the served notes as alice. */
async function openTab() {
    const simulation = testSimulation();
    const { connection } = await serveNotes({ simulation, node: "browser" });

    // open the tab over the device
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.alice);
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", "device-browser"),
        remote: (scope: string) => connection(users.alice).at(scope),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await tab.$ready;

    return tab;
}

test("end an aborted undo watch", async () => {
    const tab = await openTab();

    // watch its undo stack, aborting after the first state
    const stopping = new AbortController();
    const states: unknown[] = [];
    for await (const state of tab.$undoStack.watch(stopping.signal)) {
        states.push(state);
        stopping.abort();
    }
    await tab.$close();

    // expect the watch ended after the first state, without the abort as its failure
    expect(states).toEqual([{ canUndo: false, canRedo: false, groups: [] }]);
});

test("answer a tab's latest change after the write it was just told of", async () => {
    // ask for the latest change as the tab is told of a write
    const tab = await openTab();
    const asked: Promise<string | undefined>[] = [];
    tab.$undoStack.listen(() => {
        asked.push(tab.$undoStack.latest("done").then((entry) => entry?.mutationId));
    });
    const told: string[] = [];
    tab.$undoStack.listen((mutation) => told.push(mutation));
    for (const name of ["Travel", "Work"]) {
        await tab.notebook.create({ name }).predicted;
        await asked.at(-1);
    }
    const latest = await Promise.all(asked);

    // undo the write that a toggle follows at once
    const written = tab.notebook.create({ name: "Home" });
    const isUndone = await tab.$undoStack.undo().predicted;
    await written.predicted;
    const names = async () => (await tab.notebook.findMany()).map(({ name }) => name).toSorted();
    await expect.poll(names).toEqual(["Travel", "Work"]);
    await tab.$close();

    // expect each answer to be the write told of
    expect({ latest, isUndone }).toEqual({ latest: told.slice(0, 2), isUndone: true });
});

test("give a tab's listeners a write before its prediction settles", async () => {
    const tab = await openTab();

    // listen to the tab's notebooks, and to its notes, which the write leaves alone
    const notes = tab.note.findMany().subscribe();
    await notes.ready;
    const stopNotes = notes.listen({
        next: () => undefined,
        error: reportError,
        complete: () => undefined,
    });
    const live = tab.notebook.findMany().subscribe();
    await live.ready;
    let names: readonly string[] = [];
    const stop = live.listen({
        next: ({ value }) => (names = value.map((each) => each.name)),
        error: reportError,
        complete: () => undefined,
    });

    // create a notebook, and read what the listener has once the prediction settles
    const created = tab.notebook.create({ name: "Travel" });
    await created.predicted;
    const listened = names;
    await created;
    stop();
    stopNotes();
    await notes.close();
    await live.close();
    await tab.$close();

    expect(listened).toEqual(["Travel"]);
});

test("give a tab's reopened query the rows written while it was closed", async () => {
    const tab = await openTab();

    // read the notebooks, close the query, write one, and read again through a new query
    const names = async () => {
        const live = tab.notebook.findMany().subscribe();
        await live.ready;
        const stop = live.listen({
            next: () => undefined,
            error: reportError,
            complete: () => undefined,
        });
        const read = (await live.read()).map((each) => each.name);
        stop();
        await live.close();

        return read;
    };
    const before = await names();
    await tab.notebook.create({ name: "Travel" });
    const after = await names();
    await tab.$close();

    expect({ before, after }).toEqual({ before: [], after: ["Travel"] });
});

test("refuse a tab a notebook after its access is revoked", async () => {
    const simulation = testSimulation();
    const { access, connect, connection } = await serveNotes({ simulation, node: "browser" });
    const alice = connect(users.alice);
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const granted = await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, travel.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });

    // open a tab of bob over a device
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.bob);
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", "device-browser"),
        remote: (scope: string) => connection(users.bob).at(scope),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await tab.$ready;

    // list the notebooks, then revoke the access
    const listed = tab.notebook.findMany().subscribe();
    await listed.ready;
    const before = (await listed.read()).map((each) => each.name);
    await access(users.alice).relationship.delete({ scope: spaceId, id: granted.id });

    // refuse a read and a write at the home at once, whatever the tab still shows
    const { id } = travel;
    const bob = connect(users.bob);
    const atOnce = [
        await refusal(bob.notebook.get({ scope: spaceId, id })),
        await refusal(bob.notebook.update({ spaceId, id, name: "Mine" })),
    ];
    await expect.poll(async () => (await listed.read()).length).toBe(0);

    // open the notebook for the first time, noting each value until the home refuses it
    const seen: (readonly [string, boolean])[] = [];
    const opened = tab.notebook.get({ scope: spaceId, id: travel.id }).subscribe();
    const refused = await refusal(
        (async () => {
            for await (const { value, isComplete } of Subscription.watch(
                opened,
                AbortSignal.timeout(3000),
            )) {
                seen.push([value.name, isComplete]);
            }
        })(),
    );
    await opened.close();
    await listed.close();
    await tab.$close();

    const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", `notebook '${travel.id}' not found`];
    expect({ before, atOnce, seen, refused }).toEqual({
        before: ["Travel"],
        atOnce: [hidden, hidden],
        seen: [],
        refused: hidden,
    });
});

test("drop a notebook revoked while the device was offline", async () => {
    // share a notebook with bob, whose device lists it and goes offline
    const { access, connect, openDevice } = await serveNotes();
    const travel = await connect(users.alice).notebook.create({ spaceId, name: "Travel" });
    const granted = await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, travel.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    const device = await openDevice(users.bob, []);
    const listed = device.client.notebook.findMany().subscribe();
    device.online();
    await listed.ready;
    await device.offline();

    // revoke it, open it for the first time, and note what shows around the reconnection
    await access(users.alice).relationship.delete({ scope: spaceId, id: granted.id });
    const seen: (readonly [string, boolean])[] = [];
    const opened = device.client.notebook.get({ scope: spaceId, id: travel.id }).subscribe();
    const refused = refusal(
        (async () => {
            for await (const { value, isComplete } of Subscription.watch(
                opened,
                AbortSignal.timeout(3000),
            )) {
                seen.push([value.name, isComplete]);
            }
        })(),
    );
    await expect.poll(() => seen.length).toBe(1);
    device.online();
    const error = await refused;
    await expect.poll(async () => (await listed.read()).length).toBe(0);
    await opened.close();
    await listed.close();

    expect({ seen, error }).toEqual({
        seen: [["Travel", false]],
        error: ["NOT_FOUND", "OBJECT_NOT_FOUND", `notebook '${travel.id}' not found`],
    });
});

test("delete a revoked notebook from a device with a limit", async () => {
    // share a notebook with bob, whose device lists it and goes offline
    const { access, connect, openDevice } = await serveNotes();
    const travel = await connect(users.alice).notebook.create({ spaceId, name: "Travel" });
    const granted = await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, travel.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    const device = await openDevice(users.bob, [], { storage: { rows: 10 } });
    const listed = device.client.notebook.findMany().subscribe();
    device.online();
    await listed.ready;
    await device.offline();

    // revoke the notebook, and open another query before connecting
    await access(users.alice).relationship.delete({ scope: spaceId, id: granted.id });
    const other = device.client.notebook.findMany({ where: { name: "Other" } }).subscribe();
    device.online();
    await other.ready;
    const { $database: database } = device.client;
    await expect.poll(async () => (await database.select().from(notebook.table)).length).toBe(0);
    await other.close();
    await listed.close();
});

test("reject a refused queued write", async () => {
    // rename a notebook the home archives while the tab's device holds the rename
    const { tab, plans, renamed } = await renameArchived();
    expect(await refusal(renamed)).toEqual([
        "PRECONDITION_FAILED",
        "OBJECT_BLOCKED",
        `cannot change notebook '${plans.id}': archived, so call 'unarchive' first`,
    ]);

    // list the refusal at the tab until dismissed there
    const refusals = () =>
        tab.$sync.value.push.refusals.map((each) => [
            each.calls.map((call) => Call.label(call)),
            each.error.reason,
        ]);
    await expect.poll(refusals).toEqual([[["notebook.update"], "OBJECT_BLOCKED"]]);
    await tab.$dismiss(present(tab.$sync.value.push.refusals[0], "the refusal").id);
    await expect.poll(refusals).toEqual([]);
});

/** Rename a notebook in a tab whose device holds its push until the home archived the notebook. */
async function renameArchived() {
    const simulation = testSimulation();
    const { connect, connection } = await serveNotes({ simulation, node: "browser" });
    const alice = connect(users.alice);

    // open a tab over a device whose pushes to the home wait until released
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.alice);
    const device = principal.device.reference("universe", "device-browser");
    const released = Promise.withResolvers<void>();
    const home = connection(users.alice);
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device,
        remote: (scope: string) => holdRemote(home.at(scope), released.promise, new Set(["push"])),
        environment,
    });
    const tab = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    onTestFinished(() => tab.$close());
    await tab.$ready;

    // rename a notebook in the tab, which its device queues, then archive it at the home
    const plans = await alice.notebook.create({ spaceId, name: "Plans" });
    const live = tab.notebook.findMany({ archived: "include" }).subscribe();
    await live.ready;
    for await (const { value: notebooks } of Subscription.watch(
        live,
        simulation.clock.timeout(5000),
    )) {
        if (notebooks.length === 1) {
            break;
        }
    }
    const renamed = tab.notebook.update({ id: plans.id, name: "Old plans" });
    await renamed.predicted;
    await alice.notebook.archive({ spaceId, id: plans.id });

    // release the device's push once the tab sees the notebook archived
    for await (const { value: notebooks } of Subscription.watch(
        live,
        simulation.clock.timeout(5000),
    )) {
        if (notebooks[0]?.archivedAt != null) {
            break;
        }
    }
    released.resolve();

    return { simulation, tab, plans, renamed };
}

test("decide live checks again only as access changes", async () => {
    const simulation = testSimulation();
    const { connect, openDevice } = await serveNotes({ simulation });
    const alice = connect(users.alice);
    const plans = await alice.notebook.create({ spaceId, name: "Plans" });

    // follow every notebook and note on a device
    const device = await openDevice(users.alice, []);
    const followed = [
        device.client.notebook.findMany().subscribe(),
        device.client.note.findMany().subscribe(),
    ];
    device.online();
    await Promise.all(followed.map((each) => each.ready));

    // count the device's statements for one synced note, once earlier work settled
    const counted = async (title: string) => {
        await simulation.idle();
        const before = await Recording.read(simulation.telemetry);
        await alice.note.create({ spaceId, parent: parentOf(plans.id), title });
        await simulation.idle();

        return (await Recording.read(simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(device.client.$database));
    };

    // follow one live check, then sixty, each time syncing another note
    const answers: boolean[] = [];
    const following = new TaskGroup();
    const followOne = async (signal: AbortSignal) => {
        const check = device.client.$check(notebook, plans.id, "write");
        for await (const isAllowed of Subscription.values(check, signal)) {
            answers.push(isAllowed);
        }
    };
    const follow = (count: number) => {
        for (let index = 0; index < count; index += 1) {
            following.run(followOne);
        }
    };
    follow(1);
    await counted("first");
    const one = await counted("second");
    follow(59);
    await counted("third");
    const sixty = await counted("fourth");
    await following.close();
    await Promise.all(followed.map((each) => each.close()));

    // expect each check to decide once, and as many statements for sixty as for one
    expect({ answers, sixty }).toEqual({ answers: Array(60).fill(true), sixty: one });
});

test("decide checks from replicated access", async () => {
    const { access, connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);

    // create a notebook of alice, which bob's device cannot read yet
    const research = await alice.notebook.create({
        spaceId,
        name: "Research",
    });
    const device = await openDevice(users.bob);
    device.online();
    const checks = async () => [
        await device.client.$check(notebook, research.id, "read").read(),
        await device.client.$check(notebook, research.id, "write").read(),
        await device.client.$check(notebook, research.id, "manage").read(),
    ];
    expect(await checks()).toEqual([false, false, false]);

    // follow bob's write live, across the grant and the revocation
    const live = device.client.$check(notebook, research.id, "write");
    const closing = new AbortController();
    onTestFinished(async () => {
        closing.abort();
        await live.close();
    });
    const values = Subscription.watch(live, closing.signal);
    const next = async () => {
        const value = await values.next();

        return value.done === true ? undefined : value.value.value;
    };
    const before = await next();

    // let bob edit once the grant arrives at the device, without managing
    const granted = await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, research.id),
        role: Role.EDITOR,
        subject: principal.user.reference("universe", users.bob),
    });
    await device.waitFor(checks, [true, true, false]);
    const during = await next();

    // take the access away again once the revocation arrives at the device
    await access(users.alice).relationship.delete({ scope: spaceId, id: granted.id });
    await device.waitFor(checks, [false, false, false]);

    const after = await next();

    // advance the log with an unrelated write
    await device.client.notebook.create({ spaceId, name: "Work" }).predicted;
    const head = await device.client.$database.log.position();
    const isAdvanced = async () => (live.latest()?.position.sequence ?? 0) >= head.sequence;
    await device.waitFor(isAdvanced, true);

    // expect one live check to follow each decision
    expect([before, during, after]).toEqual([false, true, false]);
    expect(device.errors).toEqual([]);
});

test("list the rows a caller has a named permission on, live on the device", async () => {
    // let bob read two notebooks of alice
    const { access, connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const research = await alice.notebook.create({ spaceId, name: "Research" });
    const travel = await alice.notebook.create({ spaceId, name: "Travel" });
    const bob = principal.user.reference("universe", users.bob);
    for (const { id } of [research, travel]) {
        await access(users.alice).relationship.create({
            object: notebook.reference(spaceId, id),
            role: Role.VIEWER,
            subject: bob,
        });
    }

    // follow all he reads and those he writes, on his device
    const device = await openDevice(users.bob);
    device.online();
    const orderBy = { name: "asc" } as const;
    const read = device.client.notebook.findMany({ orderBy }).subscribe();
    const written = device.client.notebook.findMany({ orderBy, permission: "write" }).subscribe();
    const closing = new AbortController();
    const values = Subscription.watch(written, closing.signal);
    onTestFinished(async () => {
        closing.abort();
        await Promise.all([read.close(), written.close()]);
    });
    const listed: string[][] = [];
    const follow = async (count: number) => {
        // take the next complete list with that many rows
        for (let next = await values.next(); next.done !== true; next = await values.next()) {
            const names = next.value.value.map(({ name }) => name);
            if (next.value.isComplete && names.length === count) {
                listed.push(names);
                break;
            }
        }
    };
    const readable = async () => (await read.read()).map(({ name }) => name);
    await device.waitFor(readable, ["Research", "Travel"]);
    await follow(0);

    // let him write one, then take it back
    const granted = await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, research.id),
        role: Role.EDITOR,
        subject: bob,
    });
    await follow(1);
    await access(users.alice).relationship.delete({ scope: spaceId, id: granted.id });
    await follow(0);

    // list one he creates offline at once
    await device.offline();
    await device.client.notebook.create({ spaceId, name: "Diary" }).predicted;
    await follow(1);

    // replicate a notebook of another space, whose home alone decides it
    const { $database } = device.client;
    const [stored] = await $database.select().from(notebook.table).limit(1);
    const elsewhere = {
        ...present(stored, "a notebook on the device"),
        id: notebook.generateId(device.client.$environment),
        scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000ff"),
        name: "Elsewhere",
    };
    await $database.transaction((transaction) =>
        transaction.log.asReplica(() =>
            transaction.insert(notebook.table).values([elsewhere]).execute(),
        ),
    );
    const every = device.client.notebook
        .findMany({ orderBy, scope: EVERY_SCOPE, permission: "write" })
        .subscribe();
    const everywhere = (await every.read()).map(({ name }) => name);
    await every.close();

    expect({
        listed,
        everywhere,
        readable: await readable(),
        errors: device.errors,
    }).toEqual({
        listed: [[], ["Research"], [], ["Diary"]],
        everywhere: ["Diary", "Elsewhere"],
        readable: ["Diary", "Research", "Travel"],
        errors: [],
    });
});

test("decide group checks on the device", async () => {
    const team = { ...principal.group.reference("universe", "team"), relation: "member" };
    const { access, connect, openDevice } = await serveNotes({
        groups: new Map([[users.bob, [team]]]),
    });
    const alice = connect(users.alice);
    const bob = connect(users.bob);

    // share alice's notebook with the team bob is vouched into
    const research = await alice.notebook.create({
        spaceId,
        name: "Research",
    });
    await access(users.alice).relationship.create({
        object: notebook.reference(spaceId, research.id),
        role: Role.EDITOR,
        subject: team,
    });

    // allow on the device exactly what the server allows bob
    const device = await openDevice(users.bob);
    device.online();
    const checks = async () => [
        await device.client.$check(notebook, research.id, "read").read(),
        await device.client.$check(notebook, research.id, "write").read(),
        await device.client.$check(notebook, research.id, "manage").read(),
    ];
    expect((await bob.notebook.get({ scope: spaceId, id: research.id })).name).toBe("Research");
    await device.waitFor(checks, [true, true, false]);
    expect(device.errors).toEqual([]);
});

test("decide checks on the device under the caller's grant", async () => {
    const { connect, openDevice, database, environment } = await serveNotes();
    const alice = connect(users.alice);
    const research = await alice.notebook.create({ spaceId, name: "Research" });

    // give alice a role in the space, and a frame of hers only read on notebooks
    const app = principal.client.reference(Scope.universe.id, "notes-frame");
    const access = new TestAccess(database, environment);
    await access.replicateRole(
        space.reference(Scope.universe.id, spaceId),
        { name: "author", description: "Create notebooks", permissions: [note.permission("read")] },
        principal.user.reference(Scope.universe.id, users.alice),
    );
    await access.replicateGrant(principal.user.reference(Scope.universe.id, users.alice), app, [
        { permission: notebook.permission("read"), scope: spaceId },
    ]);

    // allow on the frame's device only what the grant allows, as its home decides
    const device = await openDevice(users.alice, undefined, { actors: [app] });
    device.online();
    const checks = async () => [
        await device.client.$check(notebook, research.id, "read").read(),
        await device.client.$check(notebook, research.id, "write").read(),
    ];
    await device.waitFor(checks, [true, false]);
    expect(device.errors).toEqual([]);
});

test("decide checks on the scope itself, whose type the device does not serve", async () => {
    // ask on a reader's device whether they may read the space, and whether they may change it
    const { openDevice } = await serveNotes();
    const device = await openDevice(users.alice);
    device.online();
    const itself = space.reference(Scope.universe.id, spaceId);
    const decided = async () => await device.client.$permissions(itself).read();

    await device.waitFor(decided, { permissions: [], phase: "live" as const, manager: null });
    expect(device.errors).toEqual([]);
});

test("resume a stream under its access", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { connect, connection } = await serveNotes({ simulation });
    const alice = connect(users.alice);
    await alice.notebook.create({
        spaceId,
        name: "Research",
    });
    const { store } = connection(users.alice);
    const subscription = {
        name: "access",
        publication: "access",
        scope: spaceId,
        target: spaceId,
        parameters: {},
        revision: FOLLOWER_REVISION,
    };

    // read a stream's first complete page and the access its first page marks, from a position or from a snapshot
    const complete = async (resumed?: {
        readonly position: Page["position"];
        readonly access: string | undefined;
    }) => {
        const controller = new AbortController();
        const pages = await store.stream(
            resumed === undefined
                ? subscription
                : {
                      ...subscription,
                      after: resumed.position,
                      ...(resumed.access === undefined ? {} : { access: resumed.access }),
                  },
            { signal: controller.signal },
        );
        let access: string | undefined;
        for await (const page of pages) {
            access ??= page.access;
            if (page.complete) {
                controller.abort();

                return { reset: page.reset, position: page.position, access };
            }
        }
        throw new TypeError("the stream ended before a complete page");
    };

    // resume a second stream after the first one's position under its access, and a third under other access
    const first = await complete();
    const resumed = await complete(first);
    const other = await complete({ position: first.position, access: "other" });

    // expect a reset only under other access, never a position before the first
    const sequence = first.position.sequence;
    expect(
        [first, resumed, other].map(({ reset, position }) => ({
            reset,
            log: position.log,
            isBefore: position.sequence < sequence,
        })),
    ).toEqual([
        { reset: true, log: first.position.log, isBefore: false },
        { reset: false, log: first.position.log, isBefore: false },
        { reset: true, log: first.position.log, isBefore: false },
    ]);
});

test("follow one's own access rows", async () => {
    // run in a world of its own, alice with a notebook
    const simulation = testSimulation();
    const { connect, connection } = await serveNotes({ simulation });
    await connect(users.alice).notebook.create({
        spaceId,
        name: "Research",
    });
    const { store } = connection(users.alice);
    const subscription = {
        name: "access",
        publication: "access",
        scope: spaceId,
        target: spaceId,
        parameters: {},
        revision: FOLLOWER_REVISION,
    };

    // read the rows up to the first complete page, without a subject and with alice as it
    const complete = async (subject?: ReturnType<typeof principal.user.reference>) => {
        const controller = new AbortController();
        const asked = subject === undefined ? subscription : { ...subscription, subject };
        const changes: Page["changes"][number][] = [];
        for await (const page of await store.stream(asked, { signal: controller.signal })) {
            changes.push(...page.changes);
            if (page.complete) {
                controller.abort();

                return changes;
            }
        }
        throw new TypeError("the stream ended before a complete page");
    };
    const alice = principal.user.reference("universe", users.alice);
    const own = await complete();
    expect({ isFilled: own.length > 0, onBehalf: await complete(alice) }).toEqual({
        isFilled: true,
        onBehalf: own,
    });
});

test("restart only on relevant access changes", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { access, connect, connection } = await serveNotes({ simulation });
    const alice = connect(users.alice);
    const research = await alice.notebook.create({
        spaceId,
        name: "Research",
    });

    // follow bob's access rows, recording every page
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const pages: Page[] = [];
    const { store } = connection(users.bob);
    const subscription = {
        name: "access",
        publication: "access",
        scope: spaceId,
        target: spaceId,
        parameters: {},
    };
    const errors: unknown[] = [];
    const following = (async () => {
        for await (const page of await store.stream(
            { ...subscription, revision: FOLLOWER_REVISION },
            { signal: controller.signal },
        )) {
            pages.push(page);
        }
    })().catch((error: unknown) => {
        // record failures other than the closing abort
        if (!controller.signal.aborted) {
            errors.push(error);
        }
    });
    await simulation.until(() => pages.some((page) => page.complete));

    // share the notebook with carol, then with bob
    const share = async (user: (typeof users)[keyof typeof users]) =>
        await access(users.alice).relationship.create({
            object: notebook.reference(spaceId, research.id),
            role: Role.VIEWER,
            subject: principal.user.reference("universe", user),
        });
    await share(users.carol);

    // have bob's stream publish the position past carol's share at the feed's next heartbeat, so a restart for it would show first
    const watermark = await connection(users.alice).store.watermark({
        scope: spaceId,
        homes: [],
    });
    await simulation.sleep(
        simulation.clock.now() + HEARTBEAT_MILLISECONDS - simulation.clock.now(),
    );
    const isPast = () =>
        pages.some(
            (page) =>
                page.complete &&
                page.position.log === watermark.log &&
                page.position.sequence >= watermark.sequence,
        );
    await simulation.until(isPast);
    const resetsPastCarol = pages.filter((page) => page.reset).length;
    const shared = await share(users.bob);

    // start one snapshot for bob's share alone, none for carol's, and deliver the share
    const resets = () => pages.filter((page) => page.reset).length;
    await simulation.until(() => resets() === 2);
    const isShared = pages.some((page) =>
        page.changes.some((change) => change.row["id"] === shared.id),
    );
    expect([resetsPastCarol, resets(), isShared]).toEqual([1, 2, true]);
    controller.abort();
    await following;
    expect(errors).toEqual([]);
});

test("show relationships to their granters and subjects", async () => {
    const { access, connect } = await serveNotes();
    const alice = connect(users.alice);

    // share alice's notebook with bob as editor and carol as viewer
    const research = await alice.notebook.create({
        spaceId,
        name: "Research",
    });
    for (const [user, role] of [
        [users.bob, Role.EDITOR],
        [users.carol, Role.VIEWER],
    ] as const) {
        await access(users.alice).relationship.create({
            object: notebook.reference(spaceId, research.id),
            role,
            subject: principal.user.reference("universe", user),
        });
    }

    // list every relationship for those who may share it, a reader's own, and none for a stranger
    const object = notebook.reference(spaceId, research.id);
    const listed = async (user: Identifier<"user">) =>
        (await access(user).relationship.findMany({ scope: spaceId, where: { object } }))
            .map(
                (item) =>
                    `${item.roleId === null ? item.relation : Role.predefined(item.roleId)?.name}:${userName(item.subject.id)}`,
            )
            .toSorted();
    expect([await listed(users.alice), await listed(users.bob), await listed(users.carol)]).toEqual(
        [["Editor:bob", "Viewer:carol"], ["Editor:bob"], ["Viewer:carol"]],
    );
    expect(await listed(users.dave)).toEqual([]);
});

test("read with limited includes", async () => {
    const { connect, database, relations } = await serveNotes();
    const alice = connect(users.alice);

    // file two notes into travel, one into work, and keep one loose
    const create = (name: string) => alice.notebook.create({ spaceId, name });
    const file = (title: string, parentId?: string) =>
        alice.note.create({
            spaceId,
            title,
            ...(parentId === undefined
                ? {}
                : { parent: { id: schema.identifier("notebook").parse(parentId) } }),
        });
    const travel = await create("Travel");
    const work = await create("Work");
    await file("Packing", travel.id);
    await file("Tickets", travel.id);
    await file("Plan", work.id);
    await file("Ideas");

    // read both directions of the notebook relation through the live view, as a method does
    const queries = new ViewSource(relations, (table) =>
        database.snapshot().read(table),
    ).collections({ notebook, note }, () => ({
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    }));
    const books = await queries.notebook.findMany({
        orderBy: { name: "asc" },
        with: { notes: { orderBy: { title: "asc" } } },
    });
    const firsts = await queries.notebook.findMany({
        orderBy: { name: "asc" },
        with: { notes: { orderBy: { title: "asc" }, limit: 1 } },
    });
    const notes = await queries.note.findMany({
        orderBy: { title: "asc" },
        with: { parent: true },
    });

    // expect every note under its notebook, the first per notebook, and a loose note's notebook null
    expect({
        books: books.map((book) => [book.name, book.notes.map((each) => each.title)]),
        firsts: firsts.map((book) => [book.name, book.notes.map((each) => each.title)]),
        notes: notes.map((each) => [each.title, each.parent?.name ?? null]),
    }).toEqual({
        books: [
            ["Travel", ["Packing", "Tickets"]],
            ["Work", ["Plan"]],
        ],
        firsts: [
            ["Travel", ["Packing"]],
            ["Work", ["Plan"]],
        ],
        notes: [
            ["Ideas", null],
            ["Packing", "Travel"],
            ["Plan", "Work"],
            ["Tickets", "Travel"],
        ],
    });
});

test("compute rollups in method reads as clients do", async () => {
    const { connect, database, relations } = await serveNotes();
    const alice = connect(users.alice);

    // file two notes into travel, one into work beside a trashed one, one loose, and leave one empty
    const create = (name: string) => alice.notebook.create({ spaceId, name });
    const file = (title: string, words: number, parentId?: string) =>
        alice.note.create({
            spaceId,
            title,
            words,
            starred: title === "Plan",
            ...(parentId === undefined
                ? {}
                : { parent: { id: schema.identifier("notebook").parse(parentId) } }),
        });
    const travel = await create("Travel");
    const work = await create("Work");
    await create("Empty");
    await file("Packing", 3, travel.id);
    await file("Tickets", 4, travel.id);
    await file("Plan", 5, work.id);
    await file("Ideas", 6);
    const draft = await file("Draft", 10, work.id);
    await alice.note.delete({ spaceId, id: draft.id });

    // measure the notebooks, filter and sort by rollups, fields and relations, and look up notebooks
    const measured = {
        orderBy: { name: "asc" },
        extras: {
            total: Expression.rollup("sum", "notes", { column: "words" }),
            average: Expression.rollup("avg", "notes", { column: "words" }),
            first: Expression.rollup("min", "notes", { column: "title" }),
            last: Expression.rollup("max", "notes", { column: "title" }),
            share: Expression.divide(Expression.column("noteCount"), Expression.literal(4)),
        },
    } as const;
    const fullest = {
        where: { noteCount: { gt: 0 }, name: { ne: "Travel" } },
        orderBy: { noteCount: "desc" },
        limit: 1,
    } as const;
    const starred = { where: { noteCount: { gt: 0 }, notes: { starred: true } } } as const;
    const either = {
        where: { OR: [{ noteCount: { gt: 1 } }, { notes: { starred: true } }] },
        orderBy: { name: "asc" },
    } as const;
    const looked = {
        orderBy: { title: "asc" },
        extras: { book: Expression.lookup("parent", "name") },
    } as const;
    const read = async (queries: {
        readonly books: (
            query: object,
        ) => PromiseLike<readonly Readonly<Record<string, unknown>>[]>;
        readonly notes: (
            query: object,
        ) => PromiseLike<readonly Readonly<Record<string, unknown>>[]>;
    }) => ({
        books: columns(
            await queries.books(measured),
            "name",
            "noteCount",
            "total",
            "average",
            "first",
            "last",
            "share",
        ),
        fullest: columns(await queries.books(fullest), "name"),
        starred: columns(await queries.books(starred), "name"),
        either: columns(await queries.books(either), "name"),
        notes: columns(await queries.notes(looked), "title", "book"),
    });
    const method = new ViewSource(relations, (table) =>
        database.snapshot().read(table),
    ).collections({ notebook, note }, () => ({
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    }));

    // read the same values in a method as clients do, leaving the trashed note out
    const expected = {
        books: [
            ["Empty", 0, null, null, null, null, 0],
            ["Travel", 2, 7, 3.5, "Packing", "Tickets", 0.5],
            ["Work", 1, 5, 5, "Plan", "Plan", 0.25],
        ],
        fullest: [["Work"]],
        starred: [["Work"]],
        either: [["Travel"], ["Work"]],
        notes: [
            ["Ideas", null],
            ["Packing", "Travel"],
            ["Plan", "Work"],
            ["Tickets", "Travel"],
        ],
    };
    const clients = await read({
        books: (query) => alice.notebook.findMany({ ...query, scope: spaceId }),
        notes: (query) => alice.note.findMany({ ...query, scope: spaceId }),
    });
    const methods = await read({
        books: (query) => method.notebook.findMany(query),
        notes: (query) => method.note.findMany(query),
    });
    expect([clients, methods]).toEqual([expected, expected]);
});

test("watch queries until aborted", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const create = (name: string) => alice.notebook.create({ spaceId, name });
    const plan = await alice.note.create({ spaceId, title: "Plan" });
    const record = (id: string, title: string) =>
        alice.edit.record({
            spaceId,
            id,
            time: EDIT_TIME,
            note: note.reference(spaceId, plan.id),
            title,
            data: {},
        });

    // watch the notebooks' names, and the names beside the notes' titles and the edits' titles
    const device = await openDevice(users.alice, [notebook, note, edit]);
    device.online();
    const query = device.client;
    const watching = new AbortController();
    const names = query.notebook.findMany({ orderBy: { name: "asc" } }).watch(watching.signal);
    const together = Subscription.latest(
        {
            books: query.notebook.findMany({ orderBy: { name: "asc" } }),
            notes: query.note.findMany({ orderBy: { title: "asc" } }),
            edits: query.edit.findMany({ orderBy: { title: "asc" } }),
        },
        watching.signal,
    );
    const named = async () =>
        (await reached(names, (rows) => rows.length === 2)).map((row) => row.name);
    const joined = async () => {
        const { books, notes, edits } = await reached(
            together,
            (rows) => rows.books.length === 2 && rows.edits.length === 2,
        );

        return [
            books.map((row) => row.name),
            notes.map((row) => row.title),
            edits.map((row) => row.title),
        ];
    };

    // see both notebooks and both edits once the second arrives, then the abort's reason
    await create("Travel");
    await create("Work");
    await record("edit-01996ab0-0000-7000-8000-0000000000e1", "Draft");
    await record("edit-01996ab0-0000-7000-8000-0000000000e2", "Final");
    const seen = [await named(), await joined()];
    watching.abort();
    const ended = await Promise.all(
        [names.next(), together.next()].map((next) => next.catch((error: unknown) => error)),
    );
    expect({ seen, ended }).toEqual({
        seen: [
            ["Travel", "Work"],
            [["Travel", "Work"], ["Plan"], ["Draft", "Final"]],
        ],
        ended: [watching.signal.reason, watching.signal.reason],
    });
});

test("relate events to notes in one query", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);

    // edit two notes once each
    const plan = await alice.note.create({ spaceId, title: "Plan" });
    const other = await alice.note.create({ spaceId, title: "Other" });
    const record = (id: string, edited: string, title: string) =>
        alice.edit.record({
            spaceId,
            id,
            time: EDIT_TIME,
            note: note.reference(spaceId, edited),
            title,
            data: {},
        });
    await record("edit-01996ab0-0000-7000-8000-0000000000e1", plan.id, "Draft");
    await record("edit-01996ab0-0000-7000-8000-0000000000e2", other.id, "Final");

    // watch the plan's edits with their note, on the device
    const device = await openDevice(users.alice, [notebook, note, edit]);
    device.online();
    const watching = new AbortController();
    const edits = device.client.edit
        .findMany({ where: { note: { title: "Plan" } }, with: { note: true } })
        .watch(watching.signal);
    const rows = await reached(edits, (each) => each.length === 1);
    watching.abort();

    expect(rows.map((row) => [row.title, row.note.title])).toEqual([["Draft", "Plan"]]);
});

/** Read a watched value until one meets a condition. */
async function reached<Value>(
    values: AsyncGenerator<Value>,
    isReached: (value: Value) => boolean,
): Promise<Value> {
    for (let next = await values.next(); next.done !== true; next = await values.next()) {
        if (isReached(next.value)) {
            return next.value;
        }
    }
    throw new TypeError("the watch ended before the value was reached");
}

test("fail queries the source refuses", async () => {
    const { connection, environment } = await serveNotes();

    // follow a space the store does not serve, as alice
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
        storage: "file",
    });
    await DeviceReplica.migrate(
        storage.database,
        schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000ff"),
        { notebook, note },
    );
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { notebook, note },
        scope: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000ff"),
        caller: principal.user.reference("universe", users.alice),
        environment,
        remote: connection(users.alice).at(
            schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000ff"),
        ),
    });
    const stopping = new AbortController();
    const tasks = new TaskGroup(stopping.signal);
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        stopping.abort();
        await tasks.join();
        await client.$close();
        await storage.close();
    });

    // watch the notebooks and read them, then read the notes after the refusal, refused each time
    const outside = [
        "NOT_FOUND",
        "SCOPE_OUTSIDE_REQUEST_NOT_FOUND",
        "scope 'space-01996ab0-0000-7000-8000-0000000000ff' in the request's scope not found",
    ];
    const watched = client.notebook.findMany().watch(stopping.signal);
    const failed = await Promise.allSettled([watched.next(), client.notebook.findMany()]);
    const again = await Promise.allSettled([client.note.findMany()]);
    const reasons = [...failed, ...again].map((outcome) =>
        outcome.status === "rejected"
            ? refusal(Promise.reject(outcome.reason))
            : Promise.resolve(outcome.value),
    );

    // settle the client's loop, which captures each refused follow after the queries reject
    await client.$store.idle();

    // expect each query to fail with the refusal, which every refused follow captured
    const captured = worldTelemetry(environment)
        .take()
        .map((exception) => exception.message);
    expect({
        reasons: await Promise.all(reasons),
        captured: [...new Set(captured)],
    }).toEqual({ reasons: [outside, outside, outside], captured: [nth(outside, 2)] });
});

test("refuse archived changes on the device", async () => {
    // archive a notebook on the server, and follow it onto alice's device with the archive
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const plans = await alice.notebook.create({ spaceId, name: "Plans" });
    await alice.notebook.archive({ spaceId, id: plans.id });
    const device = await openDevice(users.alice, []);
    device.client.notebook.findMany({ archived: "include" }).subscribe();
    device.online();
    const archived = async () =>
        (
            await device.client.$database
                .select({ archivedAt: notebook.table.archivedAt })
                .from(notebook.table)
        ).map((row) => row.archivedAt !== null);
    await device.waitFor(archived, [true]);

    // rename it on the device, which refuses before queueing the change
    const renamed = device.client.notebook.update({ id: plans.id, name: "Old plans" });

    expect(await refusal(renamed.predicted)).toEqual([
        "PRECONDITION_FAILED",
        "OBJECT_BLOCKED",
        `cannot change notebook '${plans.id}': archived, so call 'unarchive' first`,
    ]);
});

/** Stand for the notes device's election with a worker for the rest of the test. */
function openElection(
    worker: BrowserTabWorker,
    environment: Environment<"locks" | "broadcast" | "display">,
): DeviceElection {
    const election = DeviceElection.start("notes", "build", worker, environment);
    onTestFinished(() => election.close());

    return election;
}

test("fail the live queries of a refused follow", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, environment } = await serveNotes({ simulation });
    const alice = connection(users.alice);

    // refuse every stream that follows notes
    const grant = "grant-00000000-0000-7000-8000-000000000001";
    const message = `'list' on note in '${spaceId}' is forbidden: outside grant '${grant}'`;
    const remote: ObjectRemote = {
        connection: alice.connection,
        stream: (subscription, signal) => {
            const { queries = {} } = DurableParameters.parse(subscription.parameters);
            if (Object.values(queries).some((query) => query.object === note.name)) {
                throw ObjectError.of("GRANT_DENIED", message, {
                    data: {
                        permission: note.permission("list"),
                        scope: spaceId,
                        objectId: null,
                        grant,
                    },
                });
            }

            return alice.stream(subscription, signal);
        },
        request: (subscription) => alice.request(subscription),
        push: (home, push, signal) => alice.push(home, push, signal),
        apply: (subscription, pages, signer) => alice.apply(subscription, pages, signer),
        call: (scope, call, signer) => alice.call(scope, call, signer),
        search: (request, signal) => alice.search(request, signal),
        broadcast: (scope, object, event, signer) => alice.broadcast(scope, object, event, signer),
        reconnect: () => alice.reconnect(),
        describe: (scope, signal) => alice.describe(scope, signal),
        caller: (scope, signal) => alice.caller(scope, signal),
        declarations: (scope, build, kind, signal) =>
            alice.declarations(scope, build, kind, signal),
        types: (scope, request, signal) => alice.types(scope, request, signal),
    };

    // open a client following notebooks and notes
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote,
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    const notebooks = client.notebook.findMany().subscribe();
    const notes = client.note.findMany().subscribe();
    onTestFinished(() => notebooks.close());
    onTestFinished(() => notes.close());

    // settle the client's loop, which captures the refused follow after the queries reject
    const outcomes = await simulation.wait(Promise.allSettled([notes.ready, notebooks.ready]));
    await simulation.wait(client.$store.idle());

    // expect both queries to fail with the refusal, captured once
    expect([
        outcomes.map((each) =>
            each.status === "fulfilled"
                ? "ready"
                : Failure.causes(each.reason).map((error) => error.message),
        ),
        worldTelemetry(environment)
            .take()
            .map((captured) => captured.message),
    ]).toEqual([[[message], [message]], [message]]);
});

/** Open a device whose home answers each push once a given answer lets it, in a simulated world. */
async function openPushing(
    answer: () => Promise<void>,
    pushing: (home: ObjectConnection) => ObjectRemote["push"] = (home) => home.push.bind(home),
) {
    // serve the notes, and migrate the device
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, database, environment } = await serveNotes({ simulation });
    const storage = await TestDatabase.create(DeviceReplica.tables({ note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { note });
    const home = connection(users.alice).at(spaceId);
    const remote = {
        ...holdRemote(home, Promise.resolve(), new Set()),
        push: async (...given: Parameters<typeof home.push>) => {
            await answer();

            return pushing(home)(...given);
        },
    };
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote,
        objects: { note },
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });
    const pass = (duration: number) =>
        simulation.wait(environment.clock.sleep(duration, new AbortController().signal));

    return { client, database, environment, simulation, tasks, pass };
}

/** Fail as a home with a defect does. */
function breakHome(): never {
    throw Failure.error(Failure.http("INTERNAL_SERVER_ERROR", "the home is broken"));
}

test("tell of a change whose home stays unavailable, until it passes", async () => {
    // open a device whose home is unavailable, then create a note
    let isAway = true;
    const { client, database, environment, simulation, pass } = await openPushing(async () =>
        isAway
            ? Promise.reject(Failure.error(Failure.http("SERVICE_UNAVAILABLE", "the home is away")))
            : undefined,
    );
    const created = client.note.create({ title: "First" });
    await created.predicted;

    // stay calm for the first failures, then tell of it
    const failing = () => client.$sync.value.push.failing?.error.code;
    await pass(2_000);
    const early = failing();
    await pass(10_000);
    const late = failing();

    // save it once the home is back
    isAway = false;
    await pass(60_000);
    await simulation.wait(created);
    expect({ early, late, end: failing(), titles: await titles(database) }).toEqual({
        early: undefined,
        late: "SERVICE_UNAVAILABLE",
        end: undefined,
        titles: ["First"],
    });

    // log each failed push
    const messages = worldTelemetry(environment).take();
    expect(new Set(messages.map(({ message }) => message))).toEqual(new Set(["the home is away"]));
});

test("tell of a change whose pushes keep failing, until it passes or is dropped", async () => {
    // open a device whose home fails every push while it is broken
    let isBroken = true;
    const { client, database, environment, simulation, pass } = await openPushing(async () =>
        isBroken ? breakHome() : undefined,
    );

    // stay calm for the first failures, then tell of the change the later one waits for
    const sync = () => client.$sync.value.push;
    const first = client.note.create({ title: "First" });
    await first.predicted;
    const second = client.note.create({ title: "Second" });
    await second.predicted;
    await pass(2_000);
    const early = sync().failing;
    await pass(10_000);
    expect([early, sync().failing?.error.code, ObjectSync.waiting(client.$sync.value)]).toEqual([
        null,
        "INTERNAL_SERVER_ERROR",
        2,
    ]);

    // drop the first change, then let the second pass at once
    const dropped = refusal(first);
    await simulation.wait(client.$dismiss(present(sync().failing, "the failing change").id));
    isBroken = false;
    const { pending } = await client.$prediction.inspect(client.$database);
    await client.$retry(present(pending[0], "the second change"));
    await simulation.wait(second);
    expect([await dropped, await titles(database), sync()]).toEqual([
        ["INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR", "the home is broken"],
        ["Second"],
        { waiting: {}, refusals: [], failing: null },
    ]);

    // log each failed push, whose message the person does not read
    const messages = worldTelemetry(environment).take();
    expect(new Set(messages.map(({ message }) => message))).toEqual(
        new Set(["the home is broken"]),
    );
});

/** What stands before a home may answer a push while it starts, updates or moves. */
const UNDECIDED = [
    "BAD_REQUEST",
    "UNAUTHORIZED",
    "FORBIDDEN",
    "NOT_FOUND",
    "CONFLICT",
    "PRECONDITION_FAILED",
    "MISDIRECTED_REQUEST",
    "UNPROCESSABLE_CONTENT",
    "TOO_MANY_REQUESTS",
    "INTERNAL_SERVER_ERROR",
    "BAD_GATEWAY",
    "SERVICE_UNAVAILABLE",
    "GATEWAY_TIMEOUT",
] as const;

test.for(UNDECIDED)(
    "keep a change whose push fails with %s until its home answers",
    async (code) => {
        // write a note while every push fails before its home
        let isBefore = true;
        const { client, database, environment, simulation, pass } = await openPushing(async () => {
            if (isBefore) {
                throw Failure.error(Failure.http(code, "the home is away"));
            }
        });
        const created = client.note.create({ title: "First" });
        await created.predicted;
        await pass(10_000);
        const { value: sync } = client.$sync;
        const { refusals } = sync.push;

        // let the home answer
        isBefore = false;
        const { pending } = await client.$prediction.inspect(client.$database);
        await client.$retry(present(pending[0], "the waiting change"));
        await simulation.wait(created);
        worldTelemetry(environment).take();

        expect({
            waiting: ObjectSync.waiting(sync),
            refusals,
            stored: await titles(database),
            after: client.$sync.value.push,
        }).toEqual({
            waiting: 1,
            refusals: [],
            stored: ["First"],
            after: { waiting: {}, refusals: [], failing: null },
        });
    },
);

test("send other changes past one its home does not know", async () => {
    // open a device whose home does not know changes of one note
    let isEarlier = true;
    let unknown: string | undefined;
    const { client, database, environment, simulation, pass } = await openPushing(
        async () => undefined,
        (home) =>
            async (...given) => {
                const isUnknown = given[1].mutations.some(({ calls }) =>
                    calls.some(({ input }) => input["id"] === unknown),
                );
                if (isEarlier && isUnknown) {
                    throw ObjectError.of(
                        "METHOD_INVALID",
                        "method 'note.update' is invalid: unknown",
                    );
                }

                return home.push(...given);
            },
    );
    const { id } = await simulation.wait(client.note.create({ title: "First" }));
    unknown = id;

    // change it twice, then write other notes
    const changed = client.note.update({ id, title: "Second" });
    await changed.predicted;
    const changedAgain = client.note.update({ id, title: "Third" });
    await changedAgain.predicted;
    await simulation.wait(client.note.create({ title: "Other" }));
    await pass(20_000);
    await simulation.wait(client.note.create({ title: "Another" }));
    const { push } = client.$sync.value;
    const stored = await titles(database);

    // send both changes in their order once the home knows them
    isEarlier = false;
    await client.$retry(present(push.failing, "the failing change").id);
    await simulation.wait(Promise.all([changed, changedAgain]));
    worldTelemetry(environment).take();

    expect({
        stored: stored.toSorted(),
        failing: push.failing?.error.reason,
        refusals: push.refusals,
        after: client.$sync.value.push,
        end: (await titles(database)).toSorted(),
    }).toEqual({
        stored: ["Another", "First", "Other"],
        failing: "METHOD_INVALID",
        refusals: [],
        after: { waiting: {}, refusals: [], failing: null },
        end: ["Another", "Other", "Third"],
    });
});

test("send changes refused alike again with their text", async () => {
    // refuse each change a home gets until it is told otherwise
    let isRefusing = true;
    const { client, database, environment, simulation, pass } = await openPushing(
        async () => undefined,
        (home) =>
            async (...given) => {
                // answer each change with a refusal, at the home's watermark
                if (isRefusing) {
                    const error = Failure.http("FORBIDDEN", "the note is forbidden");
                    const outcomes = given[1].mutations.map(({ id }) => ({
                        id,
                        outcome: { error },
                    }));
                    const watermark = await home.store.watermark({ scope: spaceId, homes: [] });

                    return { outcomes, queued: [], watermark };
                }

                return home.push(...given);
            },
    );
    const refused = [
        refusal(client.note.create({ title: "First" })),
        refusal(client.note.create({ title: "Second" })),
    ];
    await pass(2_000);
    const changes = client.$sync.value.push.refusals;
    const left = (await client.note.findMany()).map(({ title }) => title);

    // send both again by the first once the home takes them
    isRefusing = false;
    await simulation.wait(client.$retry(nth(changes, 0).id));
    const again = (await client.note.findMany()).map(({ title }) => title);
    await pass(2_000);
    worldTelemetry(environment).take();

    expect({
        refused: await Promise.all(refused),
        texts: changes.map(({ text }) => text),
        left,
        again: again.toSorted(),
        stored: (await titles(database)).toSorted(),
        after: client.$sync.value.push,
    }).toEqual({
        refused: [
            ["FORBIDDEN", "FORBIDDEN", "the note is forbidden"],
            ["FORBIDDEN", "FORBIDDEN", "the note is forbidden"],
        ],
        texts: ["First", "Second"],
        left: [],
        again: ["First", "Second"],
        stored: ["First", "Second"],
        after: { waiting: {}, refusals: [], failing: null },
    });
});

test("fail a drop the device closes before", async () => {
    // hold the push after three failures, and drop its change meanwhile
    let count = 0;
    const held = Promise.withResolvers<void>();
    const { client, environment, tasks, pass } = await openPushing(async () => {
        count += 1;
        await (count > 3 ? held.promise : breakHome());
    });
    const created = client.note.create({ title: "First" });
    await created.predicted;
    await pass(30_000);
    const { id } = present(client.$sync.value.push.failing, "the failing change");
    const dropped = client.$dismiss(id);
    const failure = expect(dropped).rejects.toThrow(
        new DOMException("the outbox stopped before it dropped the change", "AbortError"),
    );

    // close the device, which answers the drop
    const closing = tasks.close();
    held.resolve();
    await failure;
    await closing;
    worldTelemetry(environment).take();
});

test("push a change while a followed type is undeclared", async () => {
    // follow notebooks and notes on a device, then close it
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, database, environment } = await serveNotes({ simulation });
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const given = {
        environment,
        database: storage.database,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    };
    const before = await DeviceReplica.open({ ...given, objects: { notebook, note } });
    const following = new TaskGroup();
    following.run((signal) => before.$run(signal));
    await simulation.wait(before.notebook.findMany().subscribe().ready);
    await simulation.wait(before.note.findMany().subscribe().ready);
    await following.close();
    await before.$close();

    // open it again with notes alone, as before an engine update's types arrive, and create one
    const client = await DeviceReplica.open({ ...given, objects: { note } });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });
    await simulation.wait(client.note.create({ title: "Ideas" }));

    // expect the note at home, and the follow of the undeclared type dropped without a failure
    const captured = new Set(
        worldTelemetry(environment)
            .take()
            .map(({ message }) => message),
    );
    expect([await titles(database), [...captured]]).toEqual([["Ideas"], []]);
});

test("refuse a live query outside the grant, following the others", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, database, environment } = await serveNotes({ simulation });

    // grant an installation alice's notes but not the listing of edits, and follow as it
    const installation = principal.installation.reference(spaceId, "installation-a");
    const granted = await new TestAccess(database, environment).replicateGrant(
        principal.user.reference("universe", users.alice),
        installation,
        [{ permission: notebook.permission("read") }, { permission: note.permission("read") }],
    );
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note, edit }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note, edit });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note, edit },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice, [installation]),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // follow notes and edits through one stream
    const notes = client.note.findMany().subscribe();
    const edits = client.edit.findMany().subscribe();
    onTestFinished(() => notes.close());
    onTestFinished(() => edits.close());

    // expect the edits refused with the grant's reason, and the notes synced
    const outcomes = await simulation.wait(Promise.allSettled([edits.ready, notes.ready]));
    expect(
        outcomes.map((each) =>
            each.status === "fulfilled" ? "ready" : Failure.of(each.reason).message,
        ),
    ).toEqual([
        `'list' on edit in '${spaceId}' is forbidden: outside grant '${granted.id}'`,
        "ready",
    ]);
});

test("search only the types the grant lists", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, database, environment } = await serveNotes({ simulation });

    // grant an installation alice's notes but not the listing of edits, and search as it
    const installation = principal.installation.reference(spaceId, "installation-a");
    await new TestAccess(database, environment).replicateGrant(
        principal.user.reference("universe", users.alice),
        installation,
        [{ permission: notebook.permission("read") }, { permission: note.permission("read") }],
    );
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note, edit }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note, edit });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note, edit },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice, [installation]),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });
    onTestFinished(() => client.$close());

    // write a note
    await simulation.wait(client.note.create({ title: "Ideas" }).predicted);

    // find the note only, as the grant does not list edits
    const found = client.$search("", { types: [note, edit], limit: 10 });
    onTestFinished(() => found.close());
    const { hits } = await simulation.wait(found.read());
    expect([...new Set(hits.map((hit) => hit.reference.type))]).toEqual(["note"]);
});

test("back off after dropped connections", async () => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, clock, environment } = await serveNotes({ simulation });
    const alice = connection(users.alice);

    // fail the first two pushes as a dropped connection does, recording each start
    const attempts: number[] = [];
    const remote: ObjectRemote = {
        connection: alice.connection,
        stream: (subscription, signal) => alice.stream(subscription, signal),
        request: (subscription) => alice.request(subscription),
        push: async (home, push, signal) => {
            attempts.push(clock.now());
            if (attempts.length <= 2) {
                throw SyncError.of("CONNECTION_UNAVAILABLE", "connection is unavailable: dropped");
            }

            return await alice.push(home, push, signal);
        },
        apply: (subscription, pages, signer) => alice.apply(subscription, pages, signer),
        call: (scope, call, signer) => alice.call(scope, call, signer),
        search: (request, signal) => alice.search(request, signal),
        broadcast: (scope, object, event, signer) => alice.broadcast(scope, object, event, signer),
        reconnect: () => alice.reconnect(),
        describe: (scope, signal) => alice.describe(scope, signal),
        caller: (scope, signal) => alice.caller(scope, signal),
        declarations: (scope, build, kind, signal) =>
            alice.declarations(scope, build, kind, signal),
        types: (scope, request, signal) => alice.types(scope, request, signal),
    };

    // push with retries after 20 ms and 40 ms
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        retry: { initialInterval: 20 },
        remote,
    });
    client.note.findMany().subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // confirm the note after two failures with doubling retry waits, moving time for them
    const created = client.note.create({ title: "Ideas" });
    await simulation.wait(created);
    const waits = attempts.slice(1).map((at, position) => at - nth(attempts, position));
    expect([
        worldTelemetry(environment)
            .take()
            .map((captured) => captured.message),
        attempts.length,
        nth(waits, 0) >= 20 && nth(waits, 1) >= 40,
    ]).toEqual([["connection is unavailable: dropped"], 3, true]);
});

/** Reach a home over a remote whose pushes go another way. */
function pushedBy(remote: ObjectRemote, push: ObjectRemote["push"]): ObjectRemote {
    return {
        push,
        connection: remote.connection,
        stream: (subscription, signal) => remote.stream(subscription, signal),
        request: (subscription) => remote.request(subscription),
        apply: (subscription, pages, signer) => remote.apply(subscription, pages, signer),
        call: (scope, call, signer) => remote.call(scope, call, signer),
        search: (request, signal) => remote.search(request, signal),
        broadcast: (scope, object, event, signer) => remote.broadcast(scope, object, event, signer),
        reconnect: () => remote.reconnect(),
        describe: (scope, signal) => remote.describe(scope, signal),
        caller: (scope, signal) => remote.caller(scope, signal),
        declarations: (scope, build, kind, signal) =>
            remote.declarations(scope, build, kind, signal),
        types: (scope, request, signal) => remote.types(scope, request, signal),
    };
}

test.for([
    {
        refusal: "a step-up",
        message: "authentication required: authentication assurance is too low",
        refuse: (message: string) =>
            AccessError.of("ASSURANCE_UNAUTHENTICATED", message, {
                data: {
                    permission: {
                        packageId: "package-01996ab0-0000-7000-8000-0000000000f1",
                        type: "note",
                        name: "archive",
                    },
                    scope: "space-1",
                    objectId: "note-1",
                    assurance: 2,
                },
            }),
    },
    {
        refusal: "a grant's",
        message:
            "'write' on note 'ideas' is forbidden: outside grant 'grant-00000000-0000-7000-8000-000000000001'",
        refuse: (message: string) =>
            ObjectError.of("GRANT_DENIED", message, {
                data: {
                    permission: note.permission("write"),
                    scope: spaceId,
                    objectId: "ideas",
                    grant: "grant-00000000-0000-7000-8000-000000000001",
                },
            }),
    },
])("reject $refusal refusal once", async ({ message, refuse }) => {
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 1) });
    const { connection, environment } = await serveNotes({ simulation });
    const alice = connection(users.alice);

    // refuse the first push as a call only the person lifts, counting each push
    let pushes = 0;
    const remote = pushedBy(alice, async (home, push, signal) => {
        pushes += 1;
        if (pushes === 1) {
            throw refuse(message);
        }

        return await alice.push(home, push, signal);
    });

    // open a client pushing through it
    const storage = await TestDatabase.create(DeviceReplica.tables({ notebook, note }), {
        environment,
        dialect: "sqlite",
    });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { notebook, note });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook, note },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        retry: { initialInterval: 20 },
        remote,
    });
    client.note.findMany().subscribe();
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
    });

    // reject the refused note without a retry, then confirm the next one
    const refused = client.note.create({ title: "Ideas" });
    const rejection = await simulation.wait(
        Promise.resolve(refused).then(
            () => "",
            (error: Error) => error.message,
        ),
    );
    const created = client.note.create({ title: "Plans" });
    await simulation.wait(created);
    const noteTitles = (await client.note.findMany()).map((each) => each.title);
    expect([rejection, pushes, noteTitles]).toEqual([message, 2, ["Plans"]]);
});

/** Read some named columns of each row, in order. */
function columns(rows: readonly Readonly<Record<string, unknown>>[], ...names: string[]) {
    return rows.map((row) => names.map((name) => row[name]));
}

test("refuse a rollup without its relation's type", async () => {
    const { connection, environment } = await serveNotes();
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());

    // open a client with notebooks alone, lacking the notes their note count counts
    await DeviceReplica.migrate(storage.database, spaceId, { notebook });
    const opening = DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { notebook },
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: connection(users.alice),
    });
    await expect(opening).rejects.toThrow(
        new TypeError(
            "rollup 'noteCount' of 'notebook' is invalid: the client's types lack its relation 'notes'",
        ),
    );
});

test("read once from the replica, offline too", async () => {
    const { connect, openDevice, simulation, clock } = await serveNotes();
    const alice = connect(users.alice);
    await alice.notebook.create({ spaceId, name: "Travel" });
    const device = await openDevice(users.alice, []);
    device.online();
    const { $database: database } = device.client;
    const names = async () => (await device.client.notebook.findMany()).map(({ name }) => name);

    // follow a read's query at its first read, then answer it again without a commit
    expect(await names()).toEqual(["Travel"]);
    const followed = await database.log.position();
    expect(await names()).toEqual(["Travel"]);
    expect(await database.log.position()).toEqual(followed);

    // answer a held query offline, and get an object predicted offline by its identifier
    await device.offline();
    expect(await names()).toEqual(["Travel"]);
    const { id } = await device.client.notebook.create({ spaceId, name: "Work" }).predicted;
    expect((await device.client.notebook.get({ id })).name).toBe("Work");

    // refuse a query the replica lacks once its wait passes
    const missing = refusal(device.client.note.findMany());
    await simulation.jump(clock.now() + PAST_REPLICA_MILLISECONDS);
    expect(await missing).toEqual([
        "SERVICE_UNAVAILABLE",
        "REPLICA_UNAVAILABLE",
        `replica of '${spaceId}' is unavailable: still syncing`,
    ]);
});

/** Refer to a notebook by its identifier, as a note's parent. */
function parentOf(id: string) {
    return { id: schema.identifier("notebook").parse(id) };
}

/** Order values by their JSON text. */
function byText(left: unknown, right: unknown): number {
    return JSON.stringify(left).localeCompare(JSON.stringify(right));
}

/** Record who signs each push and call through a remote, sending them as its own caller. */
function recordSigners(remote: ObjectRemote): {
    readonly remote: ObjectRemote;
    readonly signers: (readonly [string, readonly string[]])[];
} {
    // note a call beside the installations acting in it
    const signers: (readonly [string, readonly string[]])[] = [];
    const record = (verb: string, signer: Signer | undefined) =>
        signers.push([verb, (signer?.actors ?? []).map((actor) => actor.id)]);

    return {
        signers,
        remote: {
            ...holdRemote(remote, Promise.resolve(), new Set()),
            push: (home, { signer, ...push }, signal) => {
                // record each mutation's first call
                for (const { calls } of push.mutations) {
                    const { type, method } = nth(calls, 0);
                    record(`${type.type}.${method}`, signer);
                }

                return remote.push(home, push, signal);
            },
            call: (scope, call, signer) => {
                record(`${call.type.type}.${call.method}`, signer);

                return remote.call(scope, call);
            },
        },
    };
}

test("send a mounted app's calls as the app", async () => {
    // serve one device to a page and an app mounted in it
    const simulation = testSimulation();
    const { connection } = await serveNotes({ simulation, node: "browser" });
    const environment = new BrowserSimulation(simulation).environment("browser");
    const objects = { notebook, note };
    const caller = principal.user.reference("universe", users.alice);
    const { remote, signers } = recordSigners(connection(users.alice).at(spaceId));
    const worker = deviceWorker({
        database: await deviceDatabase(objects, environment),
        objects,
        caller,
        device: principal.device.reference("universe", "device-browser"),
        remote: () => remote,
        environment,
    });
    const page = ChannelReplica.open({
        package: import.meta.destack.package.id,
        actor: undefined,
        environment,
        name: "notes",
        objects,
        scope: spaceId,
        caller,
        election: openElection(worker, environment),
    });
    await page.$ready;
    const app = page.$at(spaceId, objects, MOUNTED);

    // write and read at the home as the page, then as the app
    for (const tab of [page, app]) {
        await tab.$call(notebook, "create", { name: "Travel" });
        await tab.$mutation((mutation) => mutation.collection(notebook).create({ name: "Garden" }));
        await tab.$ask(notebook, "list", { spaceId });
    }

    // undo the app's last change from the page
    await page.$undoStack.undo();
    await page.$close();

    // expect the app in its own calls and their undo alone
    const verbs = ["notebook.create", "notebook.create", "notebook.list"];
    expect(signers).toEqual([
        ...verbs.map((verb) => [verb, []]),
        ...verbs.map((verb) => [verb, [MOUNTED.id]]),
        ["notebook.undo", [MOUNTED.id]],
    ]);
});

test("send an app's queued change as the app after a restart", async () => {
    // queue a change of the page and one of the app offline
    const { connection, openDevice, environment } = await serveNotes();
    const device = await openDevice(users.alice);
    await device.client.$call(notebook, "create", { name: "Travel" }).predicted;
    const id = RequestId.create(environment);
    await device.client.$call(notebook, "create", { name: "Garden" }, { id, actor: MOUNTED })
        .predicted;
    await device.offline();

    // open the device again and push
    const objects = { notebook, note };
    const database = await device.storage.connect(DeviceReplica.tables(objects));
    await DeviceReplica.migrate(database, spaceId, objects);
    const { remote, signers } = recordSigners(connection(users.alice).at(spaceId));
    const restarted = await DeviceReplica.open({
        environment,
        database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote,
    });
    const stopping = new AbortController();
    const pushing = restarted.$push(stopping.signal).catch(() => undefined);
    await expect.poll(() => signers.length).toBe(2);
    stopping.abort();
    await pushing;
    await restarted.$close();
    await database.close();

    // expect each change from who made it, in order
    expect(signers).toEqual([
        ["notebook.create", []],
        ["notebook.create", [MOUNTED.id]],
    ]);
});

test("refuse an app's change without its session, and send the page's after it", async () => {
    // refuse to sign for the app, as an origin does once the app is uninstalled
    const { connection, connect, environment } = await serveNotes();
    const objects = { notebook, note };
    const own = connection(users.alice).at(spaceId);
    const missing = Failure.error(
        Failure.parse({
            code: "NOT_FOUND",
            reason: "INSTALLATION_NOT_FOUND",
            domain: "@destack/machine",
            message: "installation 'mail' not found",
        }),
    );
    const storage = await TestDatabase.create([], { environment });
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference("universe", users.alice),
        remote: {
            ...holdRemote(own, Promise.resolve(), new Set()),
            push: async (home, push, signal) => {
                if (push.signer !== undefined) {
                    throw missing;
                }

                return await own.push(home, push, signal);
            },
        },
    });
    const stopping = new AbortController();
    const pushing = client.$push(stopping.signal).catch(() => undefined);
    onTestFinished(async () => {
        stopping.abort();
        await pushing;
        await client.$close();
        await storage.close();
    });

    // change as the app, then as the page
    const id = RequestId.create(environment);
    const refused = refusal(
        client.$call(notebook, "create", { name: "Garden" }, { id, actor: MOUNTED }),
    );
    await client.$call(notebook, "create", { name: "Travel" });

    // expect the app's refusal, and the page's change alone at the home
    const books = await connect(users.alice).notebook.findMany({ scope: spaceId });
    expect([await refused, books.map(({ name }) => name)]).toEqual([
        ["NOT_FOUND", "INSTALLATION_NOT_FOUND", "installation 'mail' not found"],
        ["Travel"],
    ]);
});

/** Order counts by the start of their day. */
function byStart([one]: readonly [number, number], [other]: readonly [number, number]): number {
    return one - other;
}
