import { predictionTables, ReplicaSet, RequestId, Scope } from "@destack/sync";
import { TaskGroup, type Environment } from "@destack/environment";
import {
    testSimulation,
    followReplicas,
    serversOf,
    testEvents,
    worldTelemetry,
} from "../test/index.ts";
import { Recording } from "@destack/test/scenario";
import { testCallKey } from "../test/context.ts";
import { reconciliation, TestDatabase } from "@destack/db/test";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { AccessContext, Caller, Grant, none, principal, relation } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { defineDatabase, eq, Table } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Failure } from "@destack/error";
import { present, schema } from "@destack/schema";
import { defineObject, Shape, field, DURABLE_PUBLICATION } from "../index.ts";
import { ObjectStore, type ObjectStoreOptions } from "./index.ts";
import { Outbox } from "./outbox.ts";
import { tablesOf } from "../stack/db.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { users } from "../../tests/fixture/user.ts";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { edit, note, notebook } from "../test/note.ts";
import { replicaRequest } from "../replica/request.ts";
import { role } from "../access/index.ts";
import { DeviceReplica } from "../device/index.ts";

/** How long a device waits on the simulated clock for its predictions to settle: six heartbeats. */
const SETTLE_MILLISECONDS = 60_000;

/** Another person of the universe, who joined the space. */
const bobId = schema.identifier("person").parse("person-01996ab0-0000-7000-8000-000000000044");

/** A person of the universe, who joined the space. */
const adaId = schema.identifier("person").parse("person-01996ab0-0000-7000-8000-000000000042");

/** People of the universe, read and renamed by the spaces they joined, greeted by code at home. */
const person = defineObject(
    {
        name: "person",
        plural: "people",
        title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
        scope: "universe",
        fields: { name: field.string() },
        container: "scope",
        access: {
            relations: { joined: { subjects: [principal.space], grantedBy: null } },
            permissions: { read: relation("joined"), write: relation("joined") },
        },
    },
    (method) => ({
        update: method.update({ fields: ["name"] }),
        greeting: method.query({
            title: t`Greeting`,
            permission: "read",
            output: schema.object({ greeting: schema.string() }),
        }),
    }),
);

/** People as the universe serves them, greeting each by name. */
const greeted = person.implement({
    methods: {
        greeting: async (context) => ({ greeting: `hello ${context.target.name}` }),
    },
});

/** Labels the space stores itself, so its store serves their methods. */
const label = defineObject({
    name: "label",
    plural: "labels",
    title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
    scope: "universe",
    fields: { text: field.string() },
    access: {
        permissions: { read: none() },
    },
});

/** The space's grant to its installation. */
const GRANT_ID = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-000000000043");

/** The space acting as itself. */
const space = principal.space.reference(Scope.universe.id, spaceId);

/** The space's installation acting for the space under a stored grant giving some permissions. */
async function delegated(
    database: DatabaseConnection,
    environment: Pick<Environment, "clock" | "crypto" | "random">,
    permissions: readonly ("read" | "write")[],
): Promise<AccessContext> {
    // store the space's grant to its installation
    const installation = principal.installation.reference(spaceId, "installation-a");
    const granted = await new TestAccess(database, environment).replicateGrant(
        space,
        installation,
        permissions.map((name) => ({ permission: person.permission(name) })),
        environment.clock.now(),
        GRANT_ID,
    );

    return AccessContext.of(
        Grant.caller(
            { subject: space, actors: [installation] },
            [granted],
            environment.clock.now(),
        ),
        environment.clock.now(),
    );
}

/** The people the space reads, followed at the universe. */
const PEOPLE = { scope: Scope.universe.id, queries: [person.query({})] };

/** Serve ada at the universe, and a space store replicating her, with an outbox when given. */
async function serveHome(world: Environment, options: Pick<ObjectStoreOptions, "outbox"> = {}) {
    // store ada at home, joined by the space
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { person }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const replicating = await TestDatabase.create(
        defineDatabase({
            name: "space",
            ...tablesOf({
                packages: [objectPackage, { objects: { label }, tables: [] }],
                follows: [person],
                tables: [...predictionTables],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), replicating.close()]);
    });
    for (const database of [home.database, replicating.database]) {
        // store the space, ada and ada's membership at home and in the space's access replica
        const access = new TestAccess(database, world);
        await access.replicateScope(space, principal.space);
        await access.replicateScope(person.reference(Scope.universe.id, adaId), person.policy);
        await access.replicateRelationship(
            person.reference(Scope.universe.id, adaId),
            "joined",
            space,
        );
    }
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: adaId,
                        name: "Ada",
                        scope: Scope.universe.id,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            ),
    );

    // serve people at home, and replicate them into the space over the home's uplink
    const universe = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: Scope.universe,
        servers: serversOf([greeted]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: person.package },
    });
    const remote = universe.asRemote(Caller.of(space));
    const aborts: unknown[] = [];
    const store: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: space,
        servers: serversOf([label], { follows: [person], shapes: [PEOPLE] }),
        policies: [person],
        remote: {
            ...remote,
            // record why the store ends each stream
            stream: (asked, signal) => {
                signal.addEventListener("abort", () => aborts.push(signal.reason));

                return remote.stream(asked, signal);
            },
        },
        callKey: testCallKey,
        events: await testEvents(replicating.database, world),
        origin: { package: person.package },
        ...options,
    });

    // follow the universe's rows until the test ends
    const universeKey = `${Shape.replicaName(DURABLE_PUBLICATION)} ${Scope.universe.id}`;
    const { keys, tasks } = await followReplicas(store, {
        isFollowed: (key) => key === universeKey,
    });
    onTestFinished(() => tasks.close());
    expect(keys).toEqual([universeKey]);
    await new ReplicaSet(replicating.database).wait(
        Scope.universe.id,
        await home.database.log.position(),
        world.clock.timeout(5000),
    );

    // read ada's name at home
    const name = async () => {
        const [row] = await home.database
            .select({ name: person.table.name })
            .from(person.table)
            .where(eq(person.table.id, adaId));

        return present(row, "ada at home").name;
    };

    return { store, name, database: replicating.database, aborts };
}

/** Read how a promise settles: its value, or its refusal's code, reason and message. */
async function outcome(promise: Promise<unknown>): Promise<unknown> {
    let value: unknown;
    const settled = await refusal(
        promise.then((answer) => {
            value = answer;
        }),
    );

    return settled === "done" ? value : settled;
}

test("answer at the rows' home", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const { store, name, database } = await serveHome(world);
    const rename = (value: string) => ({
        id: RequestId.create(store.environment),
        calls: [person.call("update", { id: adaId, name: value })],
    });

    // greet ada at home, as the space and as its installation reading for it
    const greeting = person.call("greeting", { id: adaId });
    const asSpace = await store.query(
        AccessContext.of(Caller.of(space), world.clock.now()),
        greeting,
    );
    const asInstallation = await store.query(await delegated(database, world, ["read"]), greeting);

    // rename her under a grant giving reading alone, then under one giving writing
    const refused = await outcome(
        store.mutate(await delegated(database, world, ["read"]), rename("Ada Lovelace")),
    );
    const unchanged = await name();
    const [renamed] = await store.mutate(
        await delegated(database, world, ["read", "write"]),
        rename("Ada L."),
    );

    // greet at home, refuse the write the grant does not give, and answer the given one's row
    expect({
        asSpace,
        asInstallation,
        refused,
        unchanged,
        renamed: schema.looseObject({ name: schema.string() }).parse(renamed).name,
        home: await name(),
    }).toEqual({
        asSpace: { greeting: "hello Ada" },
        asInstallation: { greeting: "hello Ada" },
        refused: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'write' on person '${adaId}' is forbidden: outside grant 'grant-01996ab0-0000-7000-8000-000000000043'`,
        ],
        unchanged: "Ada",
        renamed: "Ada L.",
        home: "Ada L.",
    });
});

test("refuse to forward a limited caller", async () => {
    // limit the space to greeting ada and renaming her
    const world = testSimulation().environment("test");
    const { store, name } = await serveHome(world);
    const permissions = (["read", "write"] as const).map((each) => ({
        permission: person.permission(each),
        objectId: adaId,
    }));
    const limited = AccessContext.of({ ...Caller.of(space), permissions }, world.clock.now());

    // refuse sending either call home, where the limit would be lost
    const read = await outcome(store.query(limited, person.call("greeting", { id: adaId })));
    const written = await outcome(
        store.mutate(limited, {
            id: RequestId.create(store.environment),
            calls: [person.call("update", { id: adaId, name: "Ada L." })],
        }),
    );
    const refused = [
        "FORBIDDEN",
        "DELEGATE_DENIED",
        "acting on behalf is forbidden: the caller is limited to its permissions",
    ];
    expect([read, written, await name()]).toEqual([refused, refused, "Ada"]);
});

test("refuse to queue a push outside the caller's authority", async () => {
    // limit the space to renaming ada, and let its installation read her alone
    const world = testSimulation().environment("test");
    const { store, database } = await serveHome(world, { outbox: {} });
    const permissions = [{ permission: person.permission("write"), objectId: adaId }];
    const limited = { ...Caller.of(space), permissions };
    const reader = await delegated(database, world, ["read"]);

    // push a rename as each, to the store that queues it for her home
    const push = (caller: Caller) => {
        const id = RequestId.create(store.environment);
        const calls = [person.call("update", { id: adaId, name: "Ada L." })];

        return store
            .asRemote(caller)
            .push(Scope.universe.id, { mutations: [{ id, calls }], chain: [], isQueued: true });
    };
    const { outcomes, queued } = await push(limited);
    const refused = outcomes.map((each) =>
        "error" in each.outcome ? each.outcome.error.reason : "done",
    );

    // refuse the limited one's mutation, and the whole push a further grant would allow
    expect([refused, queued, await outcome(push(reader))]).toEqual([
        ["DELEGATE_DENIED"],
        [],
        [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'write' on person '${adaId}' is forbidden: outside grant '${GRANT_ID}'`,
        ],
    ]);
});

test("wait for a change that another one replaces", async () => {
    // queue a rename of ada, and wait until it leaves
    const world = testSimulation().environment("test");
    const { store, database } = await serveHome(world, { outbox: {} });
    const outbox = present(store.outbox, "the store's outbox");
    const rename = (name: string) => ({
        id: RequestId.create(world),
        calls: [person.call("update", { id: adaId, name })],
    });
    const [first, second] = [rename("Ada L."), rename("Ada M.")];
    await outbox.queue(first, "first", undefined);
    const left = outbox.left(first.id, new AbortController().signal);

    // queue another one and refuse the first over the same storage
    const other = new Outbox(store);
    await other.queue(second, "second", undefined);
    await other.prediction.reject(database, first.id, Failure.of(new Error("refused")));

    // read both changes at once
    await outbox.dismiss(first.id);
    await left;
    expect(outbox.waiting.value).toBe(1);
});

test("skip listing the requests for changes the last listing did not read", async () => {
    // run in a world of its own, following ada at home
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const start = await Recording.read(simulation.telemetry);
    const { store, database } = await serveHome(world);
    const subscriber = present(store.subscriber, "the store's subscriber");
    const access = new TestAccess(database, world);
    const bob = person.reference(Scope.universe.id, bobId);

    // read why the requests listed since a reading
    const reasons = async (before: Recording) => {
        const { spans } = (await Recording.read(simulation.telemetry)).since(before);

        return spans
            .filter((span) => span.name === "destack.replica.request.list")
            .map((span) => span.attributes["destack.replica.reason"]);
    };
    const request = async () => {
        const before = await Recording.read(simulation.telemetry);
        await store.sink.cursor(subscriber).take(reconciliation());

        return await reasons(before);
    };
    const first = await reasons(start);

    // request without changes, after bob joins, then after ada's replicated row changes
    const unchanged = await request();
    await access.replicateScope(bob, person.policy);
    await access.replicateRelationship(bob, "joined", space);
    const elsewhere = await request();
    await database.transaction((transaction) =>
        transaction
            .update(person.table)
            .set({ name: "Ada L." })
            .where(eq(person.table.id, adaId))
            .execute(),
    );
    const renamed = await request();

    // list at the first request alone, as no later change touches what the listing read
    expect({ first, unchanged, elsewhere, renamed }).toEqual({
        first: ["first"],
        unchanged: [],
        elsewhere: [],
        renamed: [],
    });
});

test("list the requests again when a follower changes beside another change", async () => {
    // run in a world of its own, following ada at home, after the first listing
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const { store, database } = await serveHome(world);
    const subscriber = present(store.subscriber, "the store's subscriber");
    await store.sink.cursor(subscriber).take(reconciliation());
    const before = await Recording.read(simulation.telemetry);

    // let bob join, which the listing never read, and follow the people as a client
    const bob = person.reference(Scope.universe.id, bobId);
    const access = new TestAccess(database, world);
    await access.replicateScope(bob, person.policy);
    await store.follow("client", [PEOPLE]);
    await store.sink.cursor(subscriber).take(reconciliation());

    // list again for the follower, which the last listing read
    const { spans } = (await Recording.read(simulation.telemetry)).since(before);
    expect(
        spans
            .filter((span) => span.name === "destack.replica.request.list")
            .map((span) => span.attributes["destack.replica.reason"]),
    ).toEqual(["touched"]);
});

test("drop the followers of a type the store no longer follows", async () => {
    // follow the people as a client, beside a type an earlier build followed
    const world = testSimulation().environment("test");
    const { store, database } = await serveHome(world);
    const subscriber = present(store.subscriber, "the store's subscriber");
    const dropped = { ...PEOPLE, queries: [{ ...person.query({}), object: "pet" }] };
    await store.follow("client", [PEOPLE, dropped]);

    // run the store once, which drops the earlier build's followers
    const stopping = new AbortController();
    const running = store.run(stopping.signal).catch(() => {});
    await store.idle();
    stopping.abort();
    await running;

    // expect the people followed, and the dropped type's row gone
    const followers = await store.followers();
    await subscriber.subscriptions(database.snapshot());
    expect(
        followers.map((each) => [each.follower, each.queries.map((query) => query.object)]),
    ).toEqual([["client", ["person"]]]);
});

test("end the stream of a revised request as an abort", async () => {
    // follow the people, then drop their request
    const world = testSimulation().environment("test");
    const { database, aborts } = await serveHome(world);
    await database.transaction((transaction) =>
        transaction
            .update(replicaRequest)
            .set({ action: "drop", digest: "revised" })
            .where(eq(replicaRequest.scope, Scope.universe.id))
            .execute(),
    );
    const isEnded = async () => aborts.length > 0;
    await database.log.waitUntil(isEnded, world.clock.timeout(SETTLE_MILLISECONDS));

    // expect the source to read a cancelled call
    expect(aborts.map((reason) => Failure.of(reason))).toEqual([
        {
            code: "CLIENT_CLOSED_REQUEST",
            reason: "CLIENT_CLOSED_REQUEST",
            domain: "http",
            message: "the request was revised",
        },
    ]);
});

test("push a long outbox", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const device = await openDevice(users.alice, undefined, {
        push: { mutations: 3 },
    });

    // queue more mutations than a push sends while offline
    const book = device.client.notebook.create({ name: "Travel" });
    const { id } = await book.predicted;
    const notes = Array.from({ length: 4 }, (_, index) =>
        device.client.note.create({ parent: { id: id }, title: `Note ${index}` }),
    );

    // confirm them all once online, the server counting every note
    device.online();
    await Promise.all([book, ...notes.map((created) => created)]);
    const stored = await alice.notebook.get({ scope: spaceId, id });
    expect([stored.noteCount, device.errors]).toEqual([4, []]);
});

test("drop a custom mutation's prediction once every replica reflects it", async () => {
    // open a device following the space's notebooks beside its roles, as an app's device does
    const { connection, environment, clock } = await serveNotes();
    const objects = { notebook, note, edit, role };
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        database: storage.database,
        objects,
        scope: spaceId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment,
        remote: connection(users.alice),
    });
    onTestFinished(() => client.$close());
    client.$collection(notebook).findMany().subscribe();

    // follow and push until the test ends
    const tasks = new TaskGroup();
    onTestFinished(() => tasks.close());
    tasks.run((signal) => client.$follow(signal));
    tasks.run((signal) => client.$push(signal));

    // archive a notebook, a custom method reading every followed table, while the roles stay unchanged
    const { id } = await client.notebook.create({ name: "Travel" });
    await client.notebook.archive({ spaceId, id });
    const { $database: database, $prediction: prediction } = client;
    const isSettled = async () => (await prediction.layers(database)).length === 0;
    await database.log.waitUntil(isSettled, clock.timeout(SETTLE_MILLISECONDS));

    expect(worldTelemetry(environment).exceptions()).toEqual([]);
});

test("follow an object until its home deletes it", async () => {
    // create a notebook at its home, then follow it through a device
    const { connect, openDevice, clock } = await serveNotes();
    const alice = connect(users.alice);
    const { id } = await alice.notebook.create({ spaceId, name: "Travel" });
    const device = await openDevice(users.alice);
    device.online();
    const followed = device.client.notebook.findFirst({ scope: spaceId, where: { id } });

    // delete it at its home once the follow shows it, and follow until it is gone
    const seen: (string | undefined)[] = [];
    for await (const row of followed.watch(clock.timeout(5000))) {
        seen.push(row?.name);
        if (row === undefined) {
            break;
        }
        await alice.notebook.delete({ spaceId, id });
    }

    expect(seen).toEqual(["Travel", undefined]);
});

test("submit recorded calls together", async () => {
    const { connect, openDevice } = await serveNotes();
    const alice = connect(users.alice);
    const device = await openDevice(users.alice);
    device.online();
    const book = device.client.notebook.create({ name: "Travel" });
    const { id: parentId } = await book.predicted;
    await book;

    // submit two recorded note creations
    const submitted = device.client.$submit([
        {
            type: note.typeReference,
            method: "create",
            release: note.package.version,
            edition: 1,
            input: { spaceId, parent: { id: parentId }, title: "Packing" },
        },
        {
            type: note.typeReference,
            method: "create",
            release: note.package.version,
            edition: 1,
            input: { spaceId, parent: { id: parentId }, title: "Tickets" },
        },
    ]);
    await submitted.predicted;
    const predicted = await device.titles();
    await submitted;
    const stored = (await alice.note.findMany({ scope: spaceId }))
        .map((item) => item.title)
        .toSorted();
    expect([predicted, stored, device.errors]).toEqual([
        ["Packing", "Tickets"],
        ["Packing", "Tickets"],
        [],
    ]);
});

test("return each pushed mutation's own commit watermark", async () => {
    const { connection, environment } = await serveNotes();
    const remote = connection(users.alice);
    const firstId = RequestId.create(environment);
    const secondId = RequestId.create(environment);
    const result = await remote.push(spaceId, {
        chain: [spaceId],
        isQueued: true,
        mutations: [
            {
                id: firstId,
                calls: [notebook.call("create", { spaceId, name: "One" })],
            },
            {
                id: secondId,
                calls: [notebook.call("create", { spaceId, name: "Two" })],
            },
        ],
    });
    const watermarks = result.outcomes.map((entry) =>
        "value" in entry.outcome ? entry.outcome.watermark?.sequence : undefined,
    );

    expect(watermarks[0]).toBeDefined();
    expect(watermarks[1]).toBeDefined();
    expect(
        present(watermarks[0], "first watermark") < present(watermarks[1], "second watermark"),
    ).toBe(true);
    expect(watermarks[1]).toBe(result.watermark.sequence);
});

test("replace the active replica when a followed subscription reshapes", async () => {
    // follow notebooks first, then reshape the same subscription to include notes
    const { connect, openDevice, clock } = await serveNotes();
    const alice = connect(users.alice);
    const { id: parentId } = await alice.notebook.create({ spaceId, name: "Travel" });
    const device = await openDevice(users.alice);
    device.online();
    const first = await device.client.notebook.findFirst({
        scope: spaceId,
        where: { id: parentId },
    });
    expect(first?.name).toBe("Travel");

    // watch notes (reshapes the active followed replica) and create a note at home
    const notes = device.client.note.findMany({ scope: spaceId });
    const seen: string[][] = [];
    const watching = (async () => {
        for await (const rows of notes.watch(clock.timeout(5000))) {
            seen.push(rows.map((row) => row.title));
            if (rows.some((row) => row.title === "Passport")) {
                break;
            }
        }
    })();
    await alice.note.create({ spaceId, parent: { id: parentId }, title: "Passport" });
    await watching;

    expect(seen.at(-1)).toEqual(["Passport"]);
});
