import { ReplicaSet, RequestId, Scope } from "@destack/sync";
import { worldTelemetry } from "../src/test/world.ts";
import {
    testSimulation,
    testIdentity,
    FeedPublisher,
    testEvents,
    serversOf,
    TestObjectStore,
} from "../src/test/index.ts";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { none, principal, relation, accessTables } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase, eq, Table } from "@destack/db";
import { ControlLoop } from "@destack/db/database";
import { type Identifier, present, schema } from "@destack/schema";
import { definePackage } from "@destack/object";
import { createClient } from "@destack/object/client";
import { Feed } from "@destack/sync/dataflow";
import { defineObject, defineShape, field, propagated } from "../src/index.ts";
import { ObjectConnection } from "../src/client/index.ts";
import { ObjectClient } from "../src/device/index.ts";
import { ObjectStore } from "../src/server/index.ts";
import { Bookmark } from "../src/procedure/bookmark.ts";
import { spacePrincipal, space } from "../src/test/space.ts";
import { TEST_CONNECTION_URL } from "../src/test/caller.ts";
import { calledPath, tapSocket } from "./fixture/socket.ts";
import { userContext, users } from "./fixture/user.ts";
import { Environment } from "@destack/environment";
import { tablesOf } from "../src/stack/db.ts";
import objectPackage from "../src/package.ts";
import { argument, plural, t } from "@destack/locale";
import { TestRemote } from "../src/test/publisher.ts";

/** How long a commit may take to arrive at a replica: 5 s, far above the milliseconds it takes. */
const REPLICA_MILLISECONDS = 5000;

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
    title: t`${plural(argument("count"), { one: "Person", other: "People" })}`,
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
    title: t`${plural(argument("count"), { one: "Room", other: "Rooms" })}`,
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
        title: t`${plural(argument("count"), { one: "Preference", other: "Preferences" })}`,
        scope: [person, room],
        fields: { name: field.string(), value: field.string() },
        access: {
            permissions: { read: none(), write: none() },
        },
        traits: [propagated({})],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write", { fields: ["value"] }),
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
            ...tablesOf({ packages: [objectPackage], follows: [HOME_FOLLOW], tables: [] }),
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
    const home = await TestObjectStore.receive(space.reference(Scope.universe.id, personId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(personId),
        servers: serversOf([preference]),
        policies: [person, room],
        database: homeStorage.database,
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
    const replica: ObjectStore = TestObjectStore.of({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spacePrincipal(roomId),
        servers: serversOf([preference], {
            follows: [HOME_FOLLOW],
        }),
        policies: [person, room],
        database: replicateStorage.database,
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
                websocket: (url, protocols) =>
                    tapSocket(
                        served.as(users.alice).websocket(preferences)(url, protocols),
                        (frame) => {
                            // record each procedure the server receives
                            const path = calledPath(frame);
                            if (path !== undefined) {
                                writes.push(`${name} ${path}`);
                            }

                            return frame;
                        },
                    ),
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
    const running = loop.run(controller.signal);
    onTestFinished(async () => {
        controller.abort();
        await running;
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
async function openRoom(world: Environment, served: Awaited<ReturnType<typeof serveHomes>>) {
    // replicate the room's preferences on the device
    const storage = await TestDatabase.create(ObjectClient.tables({ preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    const client = await ObjectClient.open({
        database: storage.database,
        objects: { preference },
        scope: roomId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.replicaConnection(roomId),
    });
    const live = client.query.preference.findMany().subscribe();

    // follow and push until the test ends
    const controller = new AbortController();
    const loops = client.run(controller.signal);
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        controller.abort();
        await loops;
        await client.close();
        await storage.close();
    });
    await live.ready;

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
async function waitFor(client: ObjectClient, condition: () => Promise<boolean>): Promise<void> {
    const isMet = await client.database.log.waitUntil(
        condition,
        client.environment.clock.timeout(REPLICA_MILLISECONDS),
    );
    if (!isMet) {
        throw new Error("the client's replica never met the condition");
    }
}

/** Wait until the client's replica has no queued mutation, its home's commits streamed back. */
async function settled(client: ObjectClient): Promise<void> {
    await waitFor(client, async () => {
        const { pending, executed } = (await client.inspect()).mutations;

        return pending + executed === 0;
    });
}

/** Wait until the client's replica has a preference. */
async function replicatedTo(client: ObjectClient, id: string): Promise<void> {
    await waitFor(
        client,
        async () => (await client.row(client.database, preference, id)) !== undefined,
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

/** The people, their rooms and their preferences, which a room's machine reads. */
const HOME = defineShape({
    name: "home",
    parameters: schema.object({}),
    objects: [person, room, preference],
    queries: () => [
        person.query({}),
        room.query({ scopes: "every" }),
        preference.query({ scopes: "every" }),
    ],
});

/** The follow of the people, their rooms and their preferences at the universe. */
const HOME_FOLLOW = HOME.at({ key: { scope: Scope.universe.id } });

test("send a write of an enclosing scope's row to its home, predicted on the room's replica and rebased once the home's commit streams back through it", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // wait for alice's theme in her room's replica
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client, failures } = await openRoom(world, served);
    await replicatedTo(client, id);

    // switch it to dark through the room's client
    const submitted = client.mutate(preference).update({ id, value: "dark" });
    await submitted.predicted;
    const predicted = Valued.parse(await client.row(client.database, preference, id)).value;
    await submitted.confirmed;
    await settled(client);
    const replicated = Valued.parse(await client.row(client.database, preference, id)).value;

    // predict dark at once, push it to the person's home, and settle once the room's replica has it
    expect({
        predicted,
        replicated,
        home: await homeTheme(served.homeDatabase, id),
        writes: served.writes.filter((write) => !write.endsWith("/store/stream")),
        failures: failures(),
    }).toEqual({
        predicted: "dark",
        replicated: "dark",
        home: "dark",
        writes: ["home /store/push", "replica /store/watermark"],
        failures: [],
    });
});

test("push a row the room's replica writes after a client subscribed to the client's stream", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // subscribe alice's client of her room, then write her theme at her person's home
    const served = await serveHomes(world);
    const { client, failures } = await openRoom(world, served);
    const id = await setTheme(served.home, "light");

    // receive the theme through the room's replica into the client's replica
    await replicatedTo(client, id);
    expect({
        value: Valued.parse(await client.row(client.database, preference, id)).value,
        failures: failures(),
    }).toEqual({ value: "light", failures: [] });
});

test("read a universe row the room's replica holds through a client of the room, reading every scope", async () => {
    // replicate alice's person and the room's preferences on her device
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const storage = await TestDatabase.create(ObjectClient.tables({ person, preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const client = await ObjectClient.open({
        database: storage.database,
        objects: { person, preference },
        scope: roomId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.replicaConnection(roomId),
    });

    // follow her person through the room until it arrives
    const controller = new AbortController();
    const loops = client.run(controller.signal);
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        controller.abort();
        await loops;
        await client.close();
    });
    const live = client.query.person
        .findMany({ scopes: "every", where: { id: personId } })
        .subscribe();
    await live.ready;

    // read the person row the room's replica holds
    const rows = await live.read();
    expect({ ids: rows.map((row) => row.id), failures: failures() }).toEqual({
        ids: [personId],
        failures: [],
    });
});

test("read a person's own universe row through a client of their scope at their home, reading every scope", async () => {
    // replicate alice's person on her device, through a client of her person's scope at its home
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const storage = await TestDatabase.create(ObjectClient.tables({ person, preference }), {
        environment: world,
        dialect: "sqlite",
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const client = await ObjectClient.open({
        database: storage.database,
        objects: { person, preference },
        scope: personId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment: world,
        remote: served.homeConnection(personId),
    });

    // follow her person until it arrives
    const controller = new AbortController();
    const loops = client.run(controller.signal);
    const failures = () => worldTelemetry(world).exceptions();
    onTestFinished(async () => {
        controller.abort();
        await loops;
        await client.close();
    });
    const live = client.query.person
        .findMany({ scopes: "every", where: { id: personId } })
        .subscribe();
    await live.ready;

    // read the person row her home stores
    const rows = await live.read();
    expect({ ids: rows.map((row) => row.id), failures: failures() }).toEqual({
        ids: [personId],
        failures: [],
    });
});

test("push a row of the room's ancestor to a client that subscribed before the room knew its chain", async () => {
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
        value: Valued.parse(await client.row(client.database, preference, id)).value,
        failures: failures(),
    }).toEqual({ value: "light", failures: [] });
});

test("wait through a replica for a home commit outside its rows, the home confirming the position at once", async () => {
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
    const isCaughtUp = await served.replica.wait(
        { scope: personId, ...head },
        world.clock.timeout(CONFIRM_MILLISECONDS),
    );

    // arrive at the position by the home's confirmation
    expect(isCaughtUp).toBe(true);
});

test("wait on a store's log for a watermark it wrote, in a scope another database homes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // take the head of the room's store, whose room row a replica of the home stores
    const served = await serveHomes(world);
    const head = await served.replica.database.log.position();

    // arrive at it on the store's log, far within the feed's heartbeat
    expect(
        await served.replica.wait(
            { scope: roomId, ...head },
            world.clock.timeout(CONFIRM_MILLISECONDS),
        ),
    ).toBe(true);
});

test("enter a scope after its replica reaches a commit its chain's scope wrote at a store homing another", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the person's preferences through a store of the universe over the home's database
    const served = await serveHomes(world);
    const universal = TestObjectStore.of({
        chain: async () => undefined,
        environment: served.home.environment,
        principal: Scope.universe,
        partitions: [personId],
        servers: serversOf([preference]),
        policies: [person, room],
        database: served.homeDatabase,
        callKey: testCallKey,
        events: await testEvents(served.homeDatabase, world),
        origin: { package: preference.package },
    });
    await using universalServed = TestObjectStore.serve(universal);

    // write alice's theme in her person's scope, keeping the watermark the write answers
    const bookmark = new Bookmark();
    const client = createClient(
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
        requestId: RequestId.create(served.home.environment),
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

test("let a caller bound to a room read its ancestors, refusing a write there and another person's scope", async () => {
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

test("let a caller whose credential reads alone read its scope, refusing a write there", async () => {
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

test("enter a scope at once past a watermark of a scope outside its chain", async () => {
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

test("refuse a mutation changing rows of two homes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // change alice's theme at her person's home and create a preference in her room at once
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client } = await openRoom(world, served);
    await replicatedTo(client, id);
    const submitted = client.mutation(async (mutation) => {
        await mutation.call(preference).update({ id, value: "dark" });
        await mutation.call(preference).create({ name: "font", value: "serif" });
    });

    expect(await refusal(submitted.predicted)).toEqual([
        "BAD_REQUEST",
        "HOMES_INVALID",
        `mutation is invalid: a mutation must change rows of one home, but its calls change rows of '${personId}' and '${roomId}'`,
    ]);
});

test("send the undo of a write of an enclosing scope's row to its home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // switch alice's theme to dark through her room's client, then undo it
    const served = await serveHomes(world);
    const id = await setTheme(served.home, "light");
    const { client, failures } = await openRoom(world, served);
    await replicatedTo(client, id);
    await client.mutate(preference).update({ id, value: "dark" }).confirmed;
    await client.undoStack.undo().confirmed;
    await settled(client);

    // run the undo at the person's home as well
    expect({
        home: await homeTheme(served.homeDatabase, id),
        replicated: Valued.parse(await client.row(client.database, preference, id)).value,
        writes: served.writes.filter((write) => !write.endsWith("/store/stream")),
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

test("read a row again at once after a one-shot read unfollowed its query", async () => {
    // replicate the room's preferences on alice's device, with her theme at her person's home
    const world = testSimulation().environment("test");
    const served = await serveHomes(world);
    const { client, failures } = await openRoom(world, served);
    const id = await setTheme(served.home, "dark");

    // wait through one live query until the theme arrives
    const live = client.query.preference.findFirst({ where: { id } }).subscribe();
    await live.ready;
    await waitFor(client, async () => (await live.read()) !== undefined);
    await live.close();

    // read it once at a time, each read following the query again right after the last unfollowed it
    const values: (string | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
        values.push((await client.query.preference.findFirst({ where: { id } }))?.value);
    }

    expect({ values, failures: failures() }).toEqual({
        values: ["dark", "dark", "dark", "dark"],
        failures: [],
    });
});
