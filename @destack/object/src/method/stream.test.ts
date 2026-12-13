import { principal, through } from "@destack/access";
import { defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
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

/** Serve tickers, counting the exits of their watch handlers. */
async function serveTickers() {
    // serve the space's tickers
    const simulation = testSimulation();
    const world = simulation.environment("server");
    const storage = await TestDatabase.create(tickerDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const exits = { count: 0 };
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
                    exits.count += 1;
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

    // open alice's ticker client over HTTP or over a store connection
    const alice = served.as(principal.user.reference(Scope.universe.id, users.alice));
    const client = (transport: "http" | "connection") =>
        transport === "http"
            ? ObjectCollection.http(tickerPackage, alice.endpoint(tickerPackage), world)
            : ObjectCollection.connection(
                  tickerPackage,
                  alice.connect(tickerPackage, { scope: spaceId }),
              );

    return { simulation, exits, client };
}

test.each(["http", "connection"] as const)(
    "stream a custom method over %s until aborted",
    async (transport) => {
        // create a ticker and open its watch stream
        const { simulation, exits, client } = await serveTickers();
        const tickers = client(transport).ticker;
        const created = await tickers.create({ spaceId, value: 1 });
        const controller = new AbortController();
        const stream = await tickers.watch(
            { spaceId, id: created.id },
            { signal: controller.signal },
        );
        const iterator = stream[Symbol.asyncIterator]();

        // read the initial value, then wake on an update commit
        const first = await iterator.next();
        await tickers.update({ spaceId, id: created.id, value: 2 });
        const second = await iterator.next();

        // abort, then wait for the handler to exit
        controller.abort();
        await iterator.next().catch(() => undefined);
        await simulation.waitUntil(() => exits.count === 1, 1000);

        expect([
            first.done === true ? undefined : first.value.row.value,
            second.done === true ? undefined : second.value.row.value,
            exits.count,
        ]).toEqual([1, 2, 1]);
    },
);

test("watch a list over a store connection", async () => {
    // watch the space's tickers, then create and update one
    const { client } = await serveTickers();
    const tickers = client("connection").ticker;
    const controller = new AbortController();
    const watched = tickers.findMany({ scope: spaceId }).watch(controller.signal);
    const iterator = watched[Symbol.asyncIterator]();
    const empty = await iterator.next();
    const created = await tickers.create({ spaceId, value: 10 });
    const inserted = await iterator.next();
    await tickers.update({ spaceId, id: created.id, value: 20 });
    const updated = await iterator.next();
    controller.abort();

    // expect the list on each commit
    const values = (read: typeof empty) =>
        read.done === true ? undefined : read.value.map((row) => row.value);
    expect([values(empty), values(inserted), values(updated)]).toEqual([[], [10], [20]]);
});

test("refuse a live read over HTTP", async () => {
    // watch tickers over HTTP
    const world = testSimulation().environment("client");
    const client = ObjectCollection.http(tickerPackage, { url: "https://store.test" }, world);
    const watched = client.ticker.findMany({ scope: spaceId }).watch(new AbortController().signal);

    // refuse it
    expect(await refusal(watched[Symbol.asyncIterator]().next())).toEqual([
        "BAD_REQUEST",
        "READ_INVALID",
        "live read of 'ticker' over HTTP is invalid: must use a replica or a store connection",
    ]);
});
