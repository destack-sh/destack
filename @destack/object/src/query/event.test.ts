import { TaskGroup } from "@destack/environment";
import { testSimulation, testEvents, serversOf, TestObjectStore } from "../test/index.ts";
import { AccessContext, Caller, none, principal, relation, through } from "@destack/access";
import { defineDatabase, TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { EventTime } from "@destack/event";
import { present, schema, type Identifier } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { defineObject, field, tablesOf } from "../index.ts";
import { EventView } from "./event.ts";
import { DeviceReplica } from "../device/index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space the visits happen in. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000e1");

/** The first event's time, in Unix microseconds. */
const START = EventTime.of(1_800_000_000_000);

/** How long a client waits on the simulated clock for the visits it follows: a minute. */
const FOLLOW_MILLISECONDS = 60_000;

/** The microseconds in a minute, the series' step. */
const MINUTE = EventTime.of(60_000);

/** Page visits, each readable by its visitor. */
const visit = defineObject(
    {
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        storage: {
            kind: "events",
            flush: { maxAge: { hours: 1 }, maxRows: 1000 },
            retention: { days: 30 },
            delivery: "exactly-once",
            indexes: ["page"],
        },
        fields: {
            /** The visitor. */
            visitor: field.reference(principal.user),
            /** The page. */
            page: field.string(),
            /** The time spent on the page, in milliseconds. */
            duration: field.number(),
            /** The page the visitor came from, absent for a direct visit. */
            data: field.json(schema.object({ referrer: schema.string().nullable() })),
        },
        access: {
            permissions: { read: relation("visitor"), create: none(), visit: relation("visitor") },
            reserved: ["read", "visit"],
        },
    },
    (method) => ({
        list: method.list(),
        get: method.get(),
        record: method.createMany({
            visibility: "package",
            fields: ["visitor", "page", "duration", "data"],
        }),
        visit: method.create({
            permission: "visit",
            fields: ["visitor", "page", "duration", "data"],
        }),
    }),
);

/** Hits on a space, readable by whoever reads the space. */
const hit = defineObject(
    {
        name: "hit",
        plural: "hits",
        title: t`${plural(argument("count"), { one: "hit", other: "hits" })}`,
        scope: space,
        storage: {
            kind: "events",
            flush: { maxAge: { hours: 1 }, maxRows: 1000 },
            retention: { days: 30 },
            delivery: "exactly-once",
        },
        fields: {
            /** The page hit. */
            page: field.string(),
            /** The hit's details. */
            data: field.json(schema.object({ referrer: schema.string().nullable() })),
        },
        access: {
            permissions: { read: through("scope", "read"), create: none() },
        },
    },
    (method) => ({
        record: method.createMany({ visibility: "package", fields: ["page", "data"] }),
    }),
);

/** Pages of a space, each counting the visits its reader made to it. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: { read: through("scope", "read") },
        },
    },
    (method) => ({
        visits: method.query({
            title: t`Visits`,
            permission: "read",
            target: "scope",
            input: schema.object({ title: schema.string() }),
            output: schema.object({ count: schema.number().int() }),
        }),
    }),
).implement({
    methods: {
        visits: async (call) => {
            // read the caller's visits of the page through the visits' listing
            const listed = await call.query(
                call.caller,
                visit.call("list", { spaceId: call.scope, where: { page: call.input.title } }),
            );

            return { count: listed.items.length };
        },
    },
});

test("list get and fold events", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        defineDatabase({
            name: "visits",
            ...tablesOf({
                packages: [objectPackage, { objects: { space, visit }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const events = await testEvents(storage.database, world, [visit.eventKind()]);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([visit]),
        callKey: testCallKey,
        events,
        origin: { package: visit.package },
    });

    // record two visits of alice a minute apart and one of bob, as the space itself
    const visited = (id: string, visitor: Identifier<"user">, title: string, minute: number) => ({
        id,
        time: START + minute * MINUTE,
        visitor: principal.user.reference(Scope.universe.id, visitor),
        page: title,
        duration: 1000 * (minute + 1),
        data: { referrer: null },
    });
    const recorded = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
        {
            id: RequestId.create(world),
            calls: [
                visit.call("record", {
                    spaceId,
                    items: [
                        visited(
                            "visit-01996ab0-0000-7000-8000-000000000001",
                            users.alice,
                            "home",
                            0,
                        ),
                        visited(
                            "visit-01996ab0-0000-7000-8000-000000000002",
                            users.alice,
                            "about",
                            1,
                        ),
                        visited("visit-01996ab0-0000-7000-8000-000000000003", users.bob, "home", 0),
                    ],
                }),
            ],
        },
    );

    // list, get and fold as alice
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const get = async (id: string) =>
        (await store.query(alice, visit.call("get", { spaceId, id }))).page;
    const fold = (where: object) =>
        store.query(
            alice,
            visit.call("series", {
                spaceId,
                where,
                fold: "sum",
                measure: "duration",
                group: ["page"],
                step: 60_000,
                from: START,
                before: START + 2 * MINUTE,
            }),
        );
    // page through the visits one at a time, bob's leaving its page empty for alice before her next
    const paged = async (cursor?: string) =>
        await store.query(
            alice,
            visit.call("list", {
                spaceId,
                orderBy: { time: "asc" },
                limit: 1,
                ...(cursor === undefined ? {} : { cursor }),
            }),
        );
    const first = await paged();
    const second = await paged(present(first.cursor, "the first page's cursor"));
    const third = await paged(present(second.cursor, "the second page's cursor"));
    expect({
        recorded,
        listed: (
            await store.query(alice, visit.call("list", { spaceId, orderBy: { time: "asc" } }))
        ).items.map((item) => item.id),
        pages: [first, second, third].map((listing) => [
            listing.items.map((item) => item.id),
            listing.cursor === null,
        ]),
        visited: await get("visit-01996ab0-0000-7000-8000-000000000002"),
        other: await refusal(get("visit-01996ab0-0000-7000-8000-000000000003")),
        folded: await fold({ visitor: { id: users.alice } }),
        unfiltered: (await refusal(fold({}))).slice(0, 2),
        foreign: (await refusal(fold({ visitor: { id: users.bob } }))).slice(0, 2),
    }).toEqual({
        recorded: [
            {
                ids: [
                    "visit-01996ab0-0000-7000-8000-000000000001",
                    "visit-01996ab0-0000-7000-8000-000000000002",
                    "visit-01996ab0-0000-7000-8000-000000000003",
                ],
            },
        ],
        listed: [
            "visit-01996ab0-0000-7000-8000-000000000001",
            "visit-01996ab0-0000-7000-8000-000000000002",
        ],
        pages: [
            [["visit-01996ab0-0000-7000-8000-000000000001"], false],
            [[], false],
            [["visit-01996ab0-0000-7000-8000-000000000002"], true],
        ],
        visited: "about",
        other: [
            "NOT_FOUND",
            "OBJECT_NOT_FOUND",
            "visit 'visit-01996ab0-0000-7000-8000-000000000003' not found",
        ],
        folded: {
            series: [
                {
                    group: { page: "home" },
                    steps: [{ start: START, value: 1000, events: 1 }],
                },
                {
                    group: { page: "about" },
                    steps: [{ start: START + MINUTE, value: 2000, events: 1 }],
                },
            ],
        },
        unfiltered: ["FORBIDDEN", "PERMISSION_DENIED"],
        foreign: ["FORBIDDEN", "PERMISSION_DENIED"],
    });
});

test("list events through the scope as its reader", async () => {
    // serve the hits of a public space, whose readers read its hits
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "hits",
            ...tablesOf({
                packages: [objectPackage, { objects: { space, hit }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const events = await testEvents(storage.database, world, [hit.eventKind()]);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([hit]),
        callKey: testCallKey,
        events,
        origin: { package: hit.package },
    });

    // record two hits as the space, then list them as alice
    const hits = [
        "hit-01996ab0-0000-7000-8000-000000000001",
        "hit-01996ab0-0000-7000-8000-000000000002",
    ];
    await store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
        id: RequestId.create(world),
        calls: [
            hit.call("record", {
                spaceId,
                items: hits.map((id, minute) => ({
                    id,
                    time: START + minute * MINUTE,
                    page: "home",
                    data: { referrer: null },
                })),
            }),
        ],
    });
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const listed = await store.query(
        alice,
        hit.call("list", { spaceId, orderBy: { time: "asc" } }),
    );
    expect(listed.items.map((item) => item.id)).toEqual(hits);
});

test("append visits publicly", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store the visits beside the space's pages
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "visits",
            ...tablesOf({
                packages: [objectPackage, { objects: { space, visit, page }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([visit, page]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world, [visit.eventKind()]),
        origin: { package: visit.package },
    });

    // append alice's visit as alice, and refuse bob appending one in her name
    const alice = userContext(users.alice, spaceId, { environment: world }).access();
    const bob = userContext(users.bob, spaceId, { environment: world }).access();
    const visited = (visitor: Identifier<"user">, id: string) =>
        visit.call("visit", {
            spaceId,
            id,
            time: START,
            visitor: principal.user.reference(Scope.universe.id, visitor),
            page: "home",
            duration: 1000,
            data: { referrer: null },
        });
    await store.mutate(alice, {
        id: RequestId.create(world),
        calls: [visited(users.alice, "visit-01996ab0-0000-7000-8000-000000000001")],
    });
    const refused = await refusal(
        store.mutate(bob, {
            id: RequestId.create(world),
            calls: [visited(users.alice, "visit-01996ab0-0000-7000-8000-000000000002")],
        }),
    );

    // count alice's visits of the page from a durable method reading them as her
    const counted = await store.query(alice, page.call("visits", { spaceId, title: "home" }));

    expect({ refused, counted }).toEqual({
        refused: ["NOT_FOUND", "OBJECT_NOT_FOUND", "visit not found"],
        counted: { count: 1 },
    });
});

test("index events by declaration", () => {
    const indexes = visit.table[TABLE]
        .constraints("sqlite")
        .flatMap((constraint) => (constraint.kind === "index" ? [constraint.name] : []))
        .toSorted();

    expect(indexes).toEqual(["visit_page", "visit_time"]);
});

test("read events after a sequence", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // record a visit, then two more after the log's position
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "visits",
            ...tablesOf({
                packages: [objectPackage, { objects: { space, visit }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const events = await testEvents(storage.database, world, [visit.eventKind()]);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([visit]),
        callKey: testCallKey,
        events,
        origin: { package: visit.package },
    });
    const record = (ids: readonly string[]) =>
        store.mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(world),
            calls: [
                visit.call("record", {
                    spaceId,
                    items: ids.map((id, minute) => ({
                        id,
                        time: START + minute * MINUTE,
                        visitor: principal.user.reference(Scope.universe.id, users.alice),
                        page: "home",
                        duration: 1000,
                        data: { referrer: null },
                    })),
                }),
            ],
        });
    await record(["visit-01996ab0-0000-7000-8000-000000000001"]);
    const { sequence: before } = await storage.database.log.position();
    await record([
        "visit-01996ab0-0000-7000-8000-000000000002",
        "visit-01996ab0-0000-7000-8000-000000000003",
    ]);

    // read only the later visits, and nothing past the sequence the read arrived at
    const view = new EventView(visit.eventKind(), { store: events });
    const later = await view.changes({ scopes: [spaceId] }, before);
    const drained = await view.changes({ scopes: [spaceId] }, later.sequence);
    expect({
        later: later.events.map((event) => event.id),
        drained: drained.events.length,
    }).toEqual({
        later: [
            "visit-01996ab0-0000-7000-8000-000000000002",
            "visit-01996ab0-0000-7000-8000-000000000003",
        ],
        drained: 0,
    });
});

test("follow visits on a client", async () => {
    // serve the visits at the space's home, and open alice's client following her home visits
    const servers = serversOf([visit]);
    const objects = await TestObjectStore.open({
        packages: servers.map((each) => each.implementation),
        scope: space.reference(Scope.universe.id, spaceId),
    });
    onTestFinished(() => objects[Symbol.asyncDispose]());
    const { environment } = objects;
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, spaceId, { visit });
    const client = await DeviceReplica.open({
        database: storage.database,
        objects: { visit },
        scope: spaceId,
        caller: principal.user.reference(Scope.universe.id, users.alice),
        environment,
        remote: objects
            .as(users.alice)
            .connect(present(servers[0], "the visits' server").implementation.package),
    });
    const followed = client.visit.findMany({ where: { page: "home" } }).subscribe();
    let tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });
    await followed.ready;

    // append two visits of alice's and one of bob's, then wait until her client has hers
    const visited = (visitor: Identifier<"user">, id: string, path: string) =>
        objects.as(visitor).call(
            visit.call("visit", {
                spaceId,
                id,
                time: START,
                visitor: principal.user.reference(Scope.universe.id, visitor),
                page: path,
                duration: 1000,
                data: { referrer: null },
            }),
        );
    await visited(users.alice, "visit-01996ab0-0000-7000-8000-0000000000a1", "home");
    await visited(users.alice, "visit-01996ab0-0000-7000-8000-0000000000a2", "about");
    await visited(users.bob, "visit-01996ab0-0000-7000-8000-0000000000a3", "home");
    await visited(users.alice, "visit-01996ab0-0000-7000-8000-0000000000a4", "home");
    const ids = async () =>
        (await storage.database.select({ id: visit.table.id }).from(visit.table))
            .map((row) => row.id)
            .toSorted();
    await storage.database.log.waitUntil(
        async () => (await ids()).length === 2,
        environment.clock.timeout(FOLLOW_MILLISECONDS),
    );

    const received = await ids();

    // stop following, append another home visit, and catch up on it once following again
    await tasks.close();
    await visited(users.alice, "visit-01996ab0-0000-7000-8000-0000000000a5", "home");
    tasks = new TaskGroup();
    tasks.run((signal) => client.$follow(signal));
    await storage.database.log.waitUntil(
        async () => (await ids()).length === 3,
        environment.clock.timeout(FOLLOW_MILLISECONDS),
    );

    // hold alice's home visits alone, without bob's or her other page's, the missed one caught up
    expect({ received, caughtUp: await ids() }).toEqual({
        received: [
            "visit-01996ab0-0000-7000-8000-0000000000a1",
            "visit-01996ab0-0000-7000-8000-0000000000a4",
        ],
        caughtUp: [
            "visit-01996ab0-0000-7000-8000-0000000000a1",
            "visit-01996ab0-0000-7000-8000-0000000000a4",
            "visit-01996ab0-0000-7000-8000-0000000000a5",
        ],
    });
});
