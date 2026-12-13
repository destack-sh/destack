import { principal, through } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import { ObjectCollection } from "../client/index.ts";
import { field } from "../field/field.ts";
import { definePackage, tablesOf } from "../index.ts";
import { defineObject } from "../object/object.ts";
import objectPackage from "../package.ts";
import { implementPackage } from "../server/index.ts";
import { ObjectStore } from "../server/store.ts";
import { testCallKey } from "../test/context.ts";
import { testEvents, testIdentity, testSimulation, TestObjectStore } from "../test/index.ts";
import { testLocal } from "../test/server.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";

/** The space holding the tickers. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-00000000b001");

/** A ticker whose values callers watch over a streaming method. */
const ticker = defineObject(
    {
        name: "ticker",
        plural: "tickers",
        title: t`${plural(argument("count"), { one: "Ticker", other: "Tickers" })}`,
        scope: space,
        fields: { value: field.integer() },
        access: {
            permissions: {
                read: through("scope", "read"),
                list: through("scope", "read"),
                create: through("scope", "read"),
                write: through("scope", "read"),
            },
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create({ fields: ["value"] }),
        update: method.update({ fields: ["value"] }),
        watch: method.stream({
            title: t`Watch`,
            permission: "read",
            output: schema.object({ row: method.row }),
        }),
    }),
);

/** The package declaring the ticker. */
const tickerPackage = definePackage({
    ...testIdentity,
    objects: [ticker],
});

/** The ticker's database. */
const tickerDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { ticker }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("stream a custom method over HTTP until aborted", async () => {
    // serve a ticker whose watch method wakes on each commit to its table
    const simulation = testSimulation();
    const world = simulation.environment("server");
    const storage = await TestDatabase.create(tickerDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    let isExited = false;
    const watched = ticker.implement({
        methods: {
            watch: async function* (call) {
                try {
                    while (!call.signal.aborted) {
                        const [row] = await call.read(ticker.table).findMany({
                            where: { id: call.target.id },
                            limit: 1,
                        });
                        if (row === undefined) {
                            return;
                        }
                        yield { row };
                        await call.wait([ticker.table]);
                    }
                } finally {
                    isExited = true;
                }
            },
        },
    });
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(implementPackage(tickerPackage, { objects: [watched] }))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(tickerPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // create a ticker and open a watch stream over HTTP
    const client = ObjectCollection.http(
        tickerPackage,
        served.as(principal.user.reference(Scope.universe.id, users.alice)).endpoint(tickerPackage),
        world,
    );
    const created = await client.ticker.create({ spaceId, value: 1 });
    const controller = new AbortController();
    const stream = await client.ticker.watch(
        { spaceId, id: created.id },
        { signal: controller.signal },
    );
    const iterator = stream[Symbol.asyncIterator]();

    // read the initial value, then wake on an update commit
    const first = await iterator.next();
    await client.ticker.update({ spaceId, id: created.id, value: 2 });
    const second = await iterator.next();

    // abort the caller signal and confirm the server handler exits cleanly
    controller.abort();
    await iterator.next().catch(() => undefined);
    await simulation.waitUntil(() => isExited, 1000);

    expect([
        first.done === true ? undefined : first.value.row.value,
        second.done === true ? undefined : second.value.row.value,
        isExited,
    ]).toEqual([1, 2, true]);
});

test("stream a stateless list query over HTTP until aborted", async () => {
    // serve tickers without opening any client replica
    const simulation = testSimulation();
    const world = simulation.environment("server");
    const storage = await TestDatabase.create(tickerDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const served = TestObjectStore.serve(
        await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            servers: [testLocal(implementPackage(tickerPackage, {}))],
            chain: async () => undefined,
            environment: world,
            origin: { package: PackageVersion.of(tickerPackage) },
            principal: spacePrincipal(spaceId),
            callKey: testCallKey,
            events: await testEvents(storage.database, world),
        }),
    );
    onTestFinished(() => served[Symbol.asyncDispose]());

    // watch findMany over HTTP, then create and update a ticker
    const client = ObjectCollection.http(
        tickerPackage,
        served.as(principal.user.reference(Scope.universe.id, users.alice)).endpoint(tickerPackage),
        world,
    );
    const controller = new AbortController();
    const watched = client.ticker.findMany({ scope: spaceId }).watch(controller.signal);
    const iterator = watched[Symbol.asyncIterator]();
    const empty = await iterator.next();
    const created = await client.ticker.create({ spaceId, value: 10 });
    const inserted = await iterator.next();
    await client.ticker.update({ spaceId, id: created.id, value: 20 });
    const updated = await iterator.next();
    controller.abort();
    await iterator.next().catch(() => undefined);

    expect([
        empty.done === true ? undefined : empty.value.map((row) => row.value),
        inserted.done === true ? undefined : inserted.value.map((row) => row.value),
        updated.done === true ? undefined : updated.value.map((row) => row.value),
    ]).toEqual([[], [10], [20]]);
});
