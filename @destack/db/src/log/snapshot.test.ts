import { eq, inArray, sql } from "../sql/index.ts";
import { expect, onTestFinished, refusal, test, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { connectPostgres } from "../postgres/connection.ts";
import { PostgresPool } from "../postgres/pool.ts";
import { TEST_SCOPE, TestDatabase } from "../test/database.ts";
import { DatabaseError } from "../error/error.ts";
import { defineTable, TABLE, type Select } from "../table/table.ts";
import type { Row } from "../table/row.ts";
import { bigint, binary, boolean, integer, json, numeric, real, text } from "../table/column.ts";
import { Order } from "../query/order.ts";
import { LogColumn, LogPosition } from "./position.ts";
import type { Snapshot, Visibility } from "./snapshot.ts";
import { Key } from "../query/key.ts";
import { ReadSet } from "./commit.ts";
import { testSimulation } from "@destack/test/world";
import { Cache, type Environment } from "@destack/environment";
import { SimulatedTelemetry } from "@destack/environment/simulation";
import { nth, present, schema } from "@destack/schema";

/** Test against PostgreSQL alone, whose pool readers wait for. */
const onPostgresql = testOn("postgresql");

/** The writes before each snapshot. */
const WRITES = 120;

/** Open a cache of rows for up to a number of lookups. */
function rowCache(environment: Environment, capacity: number): Cache<readonly Row[]> {
    return new Cache({ name: "test_rows", capacity, telemetry: environment.telemetry });
}

/** The writes between two sampled positions, sampling 20 of the 120. */
const SAMPLE_STRIDE = 6;

/** Ranked items in folders. */
const item = defineTable(
    "snapshot_item",
    {
        /** The item's key. */
        id: text("id").primaryKey(),
        /** The folder the item lives in. */
        scope: text("scope").notNull(),
        /** The rank. */
        rank: integer("rank").notNull(),
        /** A label, sometimes missing. */
        label: text("label"),
    },
    { log: {} },
);

/** Revisions whose changes at bookmarked positions survive compaction. */
const revision = defineTable(
    "snapshot_revision",
    {
        /** The revision's key. */
        id: text("id").primaryKey(),
        /** The folder the revision lives in. */
        scope: text("scope").notNull(),
        /** The revised title. */
        title: text("title").notNull(),
    },
    { log: { retention: "history" } },
);

/** The columns of a titled row. */
const titled = {
    /** The row's key. */
    id: text("id").primaryKey(),
    /** The folder the row lives in. */
    scope: text("scope").notNull(),
    /** The title. */
    title: text("title").notNull(),
};

/** Named positions, whose rows compaction keeps for the history tables. */
const bookmark = defineTable("snapshot_bookmark", {
    /** The bookmark's key. */
    id: text("id").primaryKey(),
    /** The marked position. */
    at: LogPosition.column("at").notNull(),
});

/** Numbered parts of uploads, keyed by text and an integer. */
const part = defineTable(
    "snapshot_part",
    {
        /** The upload the part belongs to. */
        upload: text("upload").primaryKey(),
        /** The part's number. */
        number: integer("number").primaryKey(),
        /** The folder the upload lives in. */
        scope: text("scope").notNull(),
        /** The part's size. */
        size: integer("size").notNull(),
    },
    { log: {} },
);

/** Grants of items in folders, keyed by the granted item. */
const grant = defineTable(
    "snapshot_grant",
    {
        /** The granted item's key. */
        id: text("id").primaryKey(),
        /** The folder the grant lives in. */
        scope: text("scope").notNull(),
    },
    { log: {} },
);

/** Samples with a column of each kind. */
const sample = defineTable(
    "snapshot_sample",
    {
        /** The sample's key. */
        id: text("id").primaryKey(),
        /** An integer. */
        count: integer("sample_count").notNull(),
        /** A real number. */
        share: real("share"),
        /** A flag. */
        isOpen: boolean("is_open").notNull(),
        /** An exact integer. */
        size: bigint("size"),
        /** An exact decimal. */
        price: numeric("price"),
        /** Bytes. */
        body: binary("body"),
        /** Any JSON value. */
        value: json("value", schema.json()),
        /** JSON that stores null. */
        always: json("always", schema.json()).notNull(),
    },
    { log: {} },
);

/** Count the prepared query cache's hits and misses a telemetry recorded so far. */
async function preparedTakes(
    telemetry: SimulatedTelemetry,
): Promise<{ hit: number; miss: number }> {
    const takes = { hit: 0, miss: 0 };
    for (const { metrics } of (await telemetry.metrics()).flatMap((each) => each.scopeMetrics)) {
        for (const metric of metrics.filter(
            (each) => each.descriptor.name === "destack.cache.requests",
        )) {
            for (const point of metric.dataPoints) {
                // add the prepared query cache's points by their result
                const { attributes, value } = point;
                if (
                    attributes["destack.cache.name"] === "prepared_query" &&
                    typeof value === "number"
                ) {
                    const result = schema
                        .enum(["hit", "miss"])
                        .parse(attributes["destack.cache.result"]);
                    takes[result] += value;
                }
            }
        }
    }

    return takes;
}

/** Draw a seeded pseudo-random number. */
function random(seed: { value: number }): number {
    seed.value = (seed.value * 1_103_515_245 + 12_345) % 2_147_483_648;

    return seed.value / 2_147_483_648;
}

/** Sort rows of the item table by key. */
function byKey(rows: readonly Row[]): Row[] {
    return rows.toSorted((left, right) =>
        Order.compare(Order.complete([], item), item, left, right),
    );
}

test("share the reads of a position with the views recording them", async () => {
    // store two items, and change one past the position
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const first = { id: "i1", scope: "inbox", rank: 1, label: null };
    const second = { id: "i2", scope: "inbox", rank: 2, label: "x" };
    await database.transaction((transaction) =>
        transaction.insert(item).values([first, second]).execute(),
    );
    const cache = rowCache(environment, 10);
    const view = database.log.at(await database.log.position(), undefined, cache);
    await database.transaction((transaction) =>
        transaction.update(item).set({ rank: 9 }).where(eq(item.id, "i1")).execute(),
    );

    // read by key and by a number, then the same through a recording view
    const touched = new Set<string>();
    const recording = view.tracking(touched);
    const answers = [];
    for (const each of [view, recording]) {
        answers.push([
            await each.lookup(item, ["id"], [["i1"], ["i3"]]),
            await each.lookup(item, ["rank"], [[2], [9]]),
        ]);
    }

    // expect the rows as they were, read once, and the table recorded
    const expected = [
        [[first], []],
        [[second], []],
    ];
    expect(answers).toEqual([expected, expected]);
    const [read, again] = await Promise.all(
        [view, recording].map((each) => each.lookup(item, ["id"], [["i1"]])),
    );
    expect([read?.[0] === again?.[0], [...touched]]).toEqual([true, [item[TABLE].sqlName]]);

    // record a shared read for a later conflict too
    const reads = new ReadSet();
    await view.recording(reads).lookup(item, ["id"], [["i1"]]);
    const touches = [first, second].map((row) =>
        reads.touches({ table: item, before: row, after: { ...row, rank: 7 } }),
    );
    expect(touches).toEqual([true, false]);
});

test("share the latest lookups between positions", async () => {
    // store three items
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const names = ["i1", "i2", "i3"];
    const rows = names.map((id, rank) => ({ id, scope: "inbox", rank, label: null }));
    await database.transaction((transaction) => transaction.insert(item).values(rows).execute());

    // look them up at two positions that share room for four of the six reads
    const cache = rowCache(environment, 4);
    const first = database.log.at(await database.log.position(), undefined, cache);
    await database.transaction((transaction) =>
        transaction.update(item).set({ rank: 9 }).where(eq(item.id, "i1")).execute(),
    );
    const second = database.log.at(await database.log.position(), undefined, cache);
    const views = [first, second];
    const read = async (view: Snapshot, id: string) =>
        nth(await view.lookup(item, ["id"], [[id]]), 0);
    const reads = [];
    for (const view of views) {
        for (const id of names) {
            reads.push(await read(view, id));
        }
    }

    // expect each position's own rows, and the latest four shared
    expect(reads.map((found) => found.map((row) => row["rank"]))).toEqual([
        [0],
        [1],
        [2],
        [9],
        [1],
        [2],
    ]);
    const again = [];
    for (const [index, found] of [...reads.entries()].toReversed()) {
        const view = nth(views, Math.floor(index / names.length));
        again.push((await read(view, nth(names, index % names.length))) === found);
    }
    expect(again).toEqual([true, true, true, true, false, false]);
});

test("share a range of images between readers", async () => {
    // change two items after a position
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const [first, second] = ["i1", "i2"].map((id) => ({
        id,
        scope: "inbox",
        rank: 0,
        label: null,
    }));
    const rows = [first, second].map((row) => present(row, "an item"));
    await database.transaction((transaction) => transaction.insert(item).values(rows).execute());
    const { sequence: after } = await database.log.position();
    for (const { id } of rows) {
        await database.transaction((transaction) =>
            transaction.update(item).set({ rank: 9 }).where(eq(item.id, id)).execute(),
        );
    }
    const { sequence: upto } = await database.log.position();

    // read past the log's end, then the range twice at once and once later
    const images = database.log.memoize();
    const failing = refusal(images(item, after, upto + 1));
    const reading = [images(item, after, upto), images(item, after, upto)];
    const reads = [...(await Promise.all(reading)), await images(item, after, upto)];

    // expect the refusal for its own reader, and the same row objects for the others
    expect(await failing).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        `log read is invalid: the log ends at ${upto}, before '${upto + 1}'`,
    ]);
    const expected = new Map(rows.map((row) => [Key.name(item, row), row]));
    expect(reads).toEqual([expected, expected, expected]);
    const shared = [...nth(reads, 0)].map(([name, row]) =>
        reads.every((read) => read.get(name) === row),
    );
    expect(shared).toEqual([true, true]);
});

test("read an empty range from a compacted log", async () => {
    // change an item, and drop the change from the log
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const { sequence: before } = await database.log.position();
    const row = { id: "i1", scope: "inbox", rank: 0, label: null };
    await database.transaction((transaction) => transaction.insert(item).values(row).execute());
    const { sequence: after } = await database.log.position();
    await database.log.compact(Number.MAX_SAFE_INTEGER, 0);

    // read an empty range at each end of the dropped one
    const images = database.log.memoize();
    expect([await images(item, before, before), await images(item, after, after)]).toEqual([
        new Map(),
        new Map(),
    ]);
});

onPostgresql("read images in memory while the pool has no connection", async () => {
    // open a migrated schema through a pool of one connection
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const pool = new PostgresPool(TestDatabase.address(), testHost(), { connections: 1 });
    onTestFinished(() => pool.end());
    const { name } = storage.database.state;
    const database = await connectPostgres(pool, [item], { environment, schema: name });

    // rank an item twice, and read the first change's image into memory
    const row = { id: "i1", scope: "inbox", rank: 0, label: null };
    const sequences: number[] = [];
    await database.transaction((transaction) => transaction.insert(item).values(row).execute());
    for (const rank of [1, 2, 3]) {
        sequences.push((await database.log.position()).sequence);
        await database.transaction((transaction) =>
            transaction.update(item).set({ rank }).where(eq(item.id, "i1")).execute(),
        );
    }
    const [after, first, second] = [nth(sequences, 0), nth(sequences, 1), nth(sequences, 2)];
    const images = database.log.memoize();
    await images(item, after, first);

    // read them again in a transaction, while a longer range waits for its connection
    let longer: ReturnType<typeof images> | undefined;
    const known = await database.transaction(async (transaction) => {
        await transaction.select().from(item).execute();
        longer = images(item, after, second);

        return await images(item, after, first);
    });

    // expect the row before its first change in both
    const expected = new Map([[Key.name(item, row), row]]);
    expect([known, await longer]).toEqual([expected, expected]);
});

test("look up the rows of a live view again", async () => {
    // look an item up before and after a change through one view
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const row = { id: "i1", scope: "inbox", rank: 1, label: null };
    await database.transaction((transaction) => transaction.insert(item).values(row).execute());
    const view = database.snapshot();
    const before = await view.lookup(item, ["id"], [["i1"]]);
    await database.transaction((transaction) =>
        transaction.update(item).set({ rank: 9 }).where(eq(item.id, "i1")).execute(),
    );
    const after = await view.lookup(item, ["id"], [["i1"]]);
    expect([before, after]).toEqual([[[row]], [[{ ...row, rank: 9 }]]]);
});

test("read earlier positions", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([item], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const seed = { value: 19 };
    const where = { scope: "inbox", rank: { gte: 2 } };
    const orderBy = { rank: "desc" } as const;

    // write at random and capture the rows at each position
    const captured: { readonly position: LogPosition; readonly rows: Select<typeof item>[] }[] = [];
    for (let index = 0; index < WRITES; index += 1) {
        const id = `i${Math.floor(random(seed) * 12)}`;
        const values = {
            id,
            scope: random(seed) < 0.8 ? "inbox" : "archive",
            rank: Math.floor(random(seed) * 6),
            label: random(seed) < 0.3 ? null : "x",
        };
        if (random(seed) < 0.2) {
            await database.transaction((transaction) =>
                transaction.delete(item).where(eq(item.id, id)).execute(),
            );
        } else {
            await database.transaction(
                async (transaction) =>
                    await transaction
                        .insert(item)
                        .values(values)
                        .onConflictDoUpdate({ target: item.id, set: values }),
            );
        }
        const rows = await database.select().from(item);
        captured.push({ position: await database.log.position(), rows });
    }

    // read the snapshot of every sixth position, the last included
    const sampled = captured.filter((_, index) => (index + 1) % SAMPLE_STRIDE === 0);
    for (const { position, rows } of sampled) {
        const snapshot = database.log.at(position);
        const matching = rows.filter((row) => row.scope === "inbox" && row.rank >= 2);
        const sorted = matching.toSorted((left, right) =>
            Order.compare(Order.complete(Order.of(orderBy), item), item, left, right),
        );

        // read the first rows of each folder at once, as a read per folder has them
        const firstOf = (scope: string) =>
            rows
                .filter((row) => row.scope === scope && row.rank >= 2)
                .toSorted((left, right) =>
                    Order.compare(Order.complete(Order.of(orderBy), item), item, left, right),
                )
                .slice(0, 3);
        expect([
            position.sequence,
            byKey(await snapshot.read(item).findMany({ where })),
            await snapshot.read(item).findFirst({ where: { id: "i3" } }),
            await snapshot.ordered(item, { where, orderBy, limit: 3 }),
            await snapshot.read(item).findMany({ where, orderBy, limit: 3 }),
            await snapshot.read(item).findMany({ where, orderBy }),
            await snapshot.windows(item, {
                where: { rank: { gte: 2 } },
                orderBy,
                limit: 3,
                partition: { column: "scope", values: ["inbox", "archive", "nowhere"] },
            }),
        ]).toEqual([
            position.sequence,
            byKey(matching),
            rows.find((row) => row.id === "i3"),
            sorted.slice(0, 3),
            sorted.slice(0, 3),
            sorted,
            [firstOf("inbox"), firstOf("archive"), []],
        ]);
    }
});

test("refuse history from before its start", async () => {
    // store a title without a log, and one in a windowed log
    const environment = testSimulation().environment("test");
    const plain = defineTable("snapshot_plain", titled);
    const windowed = defineTable("snapshot_windowed", titled, { log: {} });
    const storage = await TestDatabase.create([bookmark, plain, windowed], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const tables = [plain, windowed];

    // write both titles, and mark the position after each write
    const write = async (title: string) => {
        await database.transaction(async (transaction) => {
            for (const table of tables) {
                await transaction
                    .insert(table)
                    .values({ id: "a", scope: "inbox", title })
                    .onConflictDoUpdate({ target: table.id, set: { title } });
            }
        });
        const at = await database.log.position();
        await database.transaction((transaction) =>
            transaction.insert(bookmark).values({ id: title, at }).execute(),
        );

        return at;
    };
    const compact = () => {
        const now = environment.clock.now();

        return database.log.compact(now + 1, now);
    };

    // compact the first change, then log the history from the third on
    const first = await write("First");
    const second = await write("Second");
    await compact();
    const third = await write("Third");
    const history = [plain, windowed].map((table) =>
        defineTable(table[TABLE].name, titled, { log: { retention: "history" } }),
    );
    await database.migrate([bookmark, ...history], { scope: TEST_SCOPE });
    const fourth = await write("Fourth");
    await write("Fifth");

    // read each marked position before and after the next compaction
    const read = () =>
        Promise.all(
            [first, second, third, fourth].map((position) =>
                Promise.all(
                    history.map(async (table) => {
                        const rows = database.log.at(position).read(table).findMany({});

                        return await rows.then(
                            (found) => found.map((row) => row["title"]),
                            (error: unknown) =>
                                DatabaseError.is(error, "CHANGES_NOT_FOUND") && "refused",
                        );
                    }),
                ),
            ),
        );
    const before = await read();
    await compact();
    const refused = ["refused", "refused"];
    expect({ before, after: await read() }).toEqual({
        before: [
            refused,
            ["refused", ["Second"]],
            [["Third"], ["Third"]],
            [["Fourth"], ["Fourth"]],
        ],
        after: [refused, refused, [["Third"], ["Third"]], [["Fourth"], ["Fourth"]]],
    });
});

test("read history at marks past compaction", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([item, revision, bookmark], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const everything = {};

    // write an item and a revision, then bookmark the position
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(item)
                .values({ id: "a", scope: "inbox", rank: 1, label: null }),
    );
    await database.transaction((transaction) =>
        transaction.insert(revision).values({ id: "r", scope: "inbox", title: "First" }).execute(),
    );
    const position = await database.log.position();
    const mark = (id: string, at: LogPosition) =>
        database.transaction((transaction) =>
            transaction.insert(bookmark).values({ id, at }).execute(),
        );
    await mark("first", position);

    // rename the revision twice, bookmarking the second position alone
    const rename = (title: string) =>
        database.transaction((transaction) =>
            transaction.update(revision).set({ title }).where(eq(revision.id, "r")).execute(),
        );
    await rename("Second");
    const unmarked = await database.log.position();
    await rename("Third");
    const marked = await database.log.position();
    await mark("third", marked);
    await rename("Fourth");

    // delete the item and compact
    await database.transaction((transaction) =>
        transaction.delete(item).where(eq(item.id, "a")).execute(),
    );
    const now = world.clock.now();
    await database.log.compact(now + 1, now);
    const snapshot = database.log.at(position);

    // keep the revision's first change after each bookmarked position
    const kept = await database.execute(
        sql`SELECT "row" FROM ${sql.relation("__destack_log")} WHERE kind = 'change' ORDER BY sequence`,
        schema.object({ row: schema.unknown() }),
    );
    expect(kept.map((entry) => LogColumn.object(entry.row, database.dialect)["title"])).toEqual([
        "Second",
        "Fourth",
    ]);

    // restore the history table at each bookmark, and refuse the window table and other positions
    expect(await snapshot.read(revision).findMany({ where: everything })).toEqual([
        { id: "r", scope: "inbox", title: "First" },
    ]);
    expect(await database.log.at(marked).read(revision).findMany({ where: everything })).toEqual([
        { id: "r", scope: "inbox", title: "Third" },
    ]);
    expect(await refusal(snapshot.read(item).findMany({ where: everything }))).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        `changes after '${position.sequence}' not found: they were compacted, so list the tables again`,
    ]);
    expect(
        await refusal(database.log.at(unmarked).read(revision).findMany({ where: everything })),
    ).toEqual([
        "NOT_FOUND",
        "CHANGES_NOT_FOUND",
        `changes after '${unmarked.sequence}' not found: they were compacted, so list the tables again`,
    ]);

    // refuse reads after a new epoch
    await database.log.renew();
    const { epoch } = await database.log.position();
    expect(await refusal(snapshot.read(revision).findMany({ where: everything }))).toEqual([
        "CONFLICT",
        "EPOCH_CONFLICT",
        `cannot read position of epoch ${position.epoch}: not in the log's epoch ${epoch}`,
    ]);
});

test("read the latest commit inside writes", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([item], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(item)
                .values({ id: "i1", scope: "inbox", rank: 1, label: "x" }),
    );
    const committed = await database.log.position();

    // write inside a transaction and read the head and a snapshot
    const [position, rows, row] = await database.transaction(async (transaction) => {
        await transaction.update(item).set({ rank: 5 }).where(eq(item.id, "i1"));
        await transaction.insert(item).values({ id: "i2", scope: "inbox", rank: 2 });
        const head = await transaction.log.position();
        const snapshot = transaction.log.at(head);

        return [
            head,
            await snapshot.read(item).findMany({ where: { scope: "inbox" } }),
            await snapshot.read(item).findFirst({ where: { id: "i2" } }),
        ] as const;
    });

    // show the latest commit without the transaction's writes
    expect([position, rows, row]).toEqual([
        committed,
        [{ id: "i1", scope: "inbox", rank: 1, label: "x" }],
        undefined,
    ]);
});

test("read under an overlay", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([item], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const seed = { value: 7 };
    const where = { scope: "inbox", rank: { gte: 2 } };
    const orderBy = { rank: "desc" } as const;

    // put rows over some keys and remove others
    const overlay = new Map<string, Select<typeof item> | null>();
    for (let index = 0; index < 12; index += 1) {
        const draw = random(seed);
        if (draw < 0.25) {
            overlay.set(`i${index}`, null);
        } else if (draw < 0.5) {
            const rank = Math.floor(random(seed) * 6);
            overlay.set(`i${index}`, { id: `i${index}`, scope: "inbox", rank, label: "b" });
        }
    }
    const layered = {
        rows: async () => new Map([...overlay].map(([id, row]) => [Key.name(item, { id }), row])),
        changes: () => Promise.reject(new TypeError("the overlay shows rows alone")),
    };

    // write at random and capture the rows at each position
    const captured: { readonly position: LogPosition; readonly rows: Select<typeof item>[] }[] = [];
    for (let index = 0; index < WRITES; index += 1) {
        const id = `i${Math.floor(random(seed) * 12)}`;
        const values = {
            id,
            scope: random(seed) < 0.8 ? "inbox" : "archive",
            rank: Math.floor(random(seed) * 6),
            label: random(seed) < 0.3 ? null : "x",
        };
        if (random(seed) < 0.2) {
            await database.transaction((transaction) =>
                transaction.delete(item).where(eq(item.id, id)).execute(),
            );
        } else {
            await database.transaction(
                async (transaction) =>
                    await transaction
                        .insert(item)
                        .values(values)
                        .onConflictDoUpdate({ target: item.id, set: values }),
            );
        }
        captured.push({
            position: await database.log.position(),
            rows: await database.select().from(item),
        });
    }

    // read each position's snapshot and the live one under the overlay
    const live = { position: undefined, rows: await database.select().from(item) };
    for (const { position, rows } of [...captured, live]) {
        const snapshot = (
            position === undefined ? database.snapshot() : database.log.at(position)
        ).layer(layered);
        const kept = rows.filter((row) => !overlay.has(row.id));
        const shown = [...kept, ...[...overlay.values()].filter((row) => row !== null)];
        const matching = shown.filter((row) => row.scope === "inbox" && row.rank >= 2);
        const sorted = matching.toSorted((left, right) =>
            Order.compare(Order.complete(Order.of(orderBy), item), item, left, right),
        );
        expect([
            position?.sequence,
            byKey(await snapshot.read(item).findMany({ where })),
            await snapshot.read(item).findFirst({ where: { id: "i3" } }),
            await snapshot.ordered(item, { where, orderBy, limit: 3 }),
        ]).toEqual([
            position?.sequence,
            byKey(matching),
            shown.find((row) => row.id === "i3"),
            sorted.slice(0, 3),
        ]);
    }
});

test("query rows of every column kind in place of the stored ones", async () => {
    // store three samples
    const environment = testSimulation().environment("test");
    const storage = await TestDatabase.create([sample], { environment, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const empty: Select<typeof sample> = {
        id: "empty",
        count: 0,
        share: null,
        isOpen: false,
        size: null,
        price: null,
        body: null,
        value: null,
        always: null,
    };
    const full: Select<typeof sample> = {
        id: "full",
        count: -7,
        share: 0.5,
        isOpen: true,
        size: 9_007_199_254_740_993n,
        price: "12.50",
        body: new Uint8Array([0, 92, 255]),
        value: "a 'text'",
        always: { nested: [1, null, "2"] },
    };
    await database.transaction(async (transaction) => {
        await transaction.insert(sample).values([empty, { ...full, id: "gone" }, full]);
    });
    const position = await database.log.position();

    // list the stored samples equal to those a snapshot has, column by column
    const names = Object.keys(empty);
    const unchanged = async (snapshot: Snapshot) => {
        const isSame = sql.join(
            names.map((name) => {
                const column = sql.identifier(sample[TABLE].column(name).definition.name);

                return sql`shown.${column} IS NOT DISTINCT FROM stored.${column}`;
            }),
            sql` AND `,
        );

        const same = await snapshot.query(
            async (source) => sql`SELECT stored.id AS id FROM ${sample} AS stored
                INNER JOIN ${source(sample)} AS shown ON ${isSame}`,
            schema.object({ id: schema.string() }),
        );

        return same.map(({ id }) => id).toSorted();
    };

    // put the same rows over the stored ones, and remove one
    const layered = database.snapshot().layer({
        rows: async () =>
            new Map([
                [Key.name(sample, empty), empty],
                [Key.name(sample, full), full],
                [Key.name(sample, { id: "gone" }), null],
            ]),
        changes: () => Promise.reject(new TypeError("the overlay shows rows alone")),
    });
    expect({
        live: await unchanged(database.snapshot()),
        layered: await unchanged(layered),
    }).toEqual({
        live: ["empty", "full", "gone"],
        layered: ["empty", "full"],
    });

    // change each sample, then read them as they were
    await database.transaction(async (transaction) => {
        await transaction.update(sample).set({ count: 1 });
        await transaction.delete(sample).where(eq(sample.id, "gone"));
    });
    const earlier = await database.log.at(position).query(
        async (source) => sql`SELECT shown.id AS id, CAST(shown.sample_count AS INTEGER) AS count
            FROM ${source(sample)} AS shown`,
        schema.object({ id: schema.string(), count: schema.number() }),
    );
    expect(new Map(earlier.map(({ id, count }) => [id, count]))).toEqual(
        new Map([
            ["empty", 0],
            ["full", -7],
            ["gone", -7],
        ]),
    );
});

test("select by text and integer keys", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([part], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction((transaction) =>
        transaction
            .insert(part)
            .values([
                { upload: "u", number: 1, scope: "inbox", size: 10 },
                { upload: "u", number: 2, scope: "inbox", size: 20 },
                { upload: "v", number: 1, scope: "inbox", size: 30 },
            ])
            .execute(),
    );

    // read two stored keys and a missing one
    const rows = await database.snapshot().select(
        part,
        ["upload", "number"],
        [
            ["u", 2],
            ["u", 3],
            ["v", 1],
        ],
    );
    expect(
        rows.toSorted((left, right) => Order.compare(Order.complete([], part), part, left, right)),
    ).toEqual([
        { upload: "u", number: 2, scope: "inbox", size: 20 },
        { upload: "v", number: 1, scope: "inbox", size: 30 },
    ]);
});

test("fill pages in batches", async () => {
    // store twenty items, ranked 1 to 20
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction((transaction) =>
        transaction
            .insert(item)
            .values(
                Array.from({ length: 20 }, (_, index) => ({
                    id: `i${String(index + 1).padStart(2, "0")}`,
                    scope: "inbox",
                    rank: index + 1,
                    label: null,
                })),
            )
            .execute(),
    );

    // match candidates above rank 2 in SQL, and show only every third of them in memory
    const batches: number[] = [];
    const visible = {
        candidates: sql`${item.rank} > 2`,
        decide: async (rows: readonly Row[]) => {
            batches.push(rows.length);

            return new Set(
                rows.flatMap((row, position) => (Number(row["rank"]) % 3 === 0 ? [position] : [])),
            );
        },
    };
    const page = await database.snapshot().ordered(item, {
        where: {},
        orderBy: { rank: "asc" },
        limit: 4,
        visible,
    });

    // read batches of 4, 8 and 16 candidates until four visible rows fill the page
    expect({ ranks: page.map((row) => row.rank), batches }).toEqual({
        ranks: [3, 6, 9, 12],
        batches: [4, 8, 16],
    });
});

test.each([1, 2, 3, 4, 5, 6, 7, 8])("fill pages amid writes, seed %i", async (value) => {
    // store forty items at a position
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const seed = { value };
    const pick = (count: number) => Math.floor(random(seed) * count);
    const itemAt = (index: number) => ({
        id: `i${String(index).padStart(2, "0")}`,
        scope: "inbox",
        rank: pick(100),
        label: pick(4) === 0 ? "shown" : null,
    });
    const items = Array.from({ length: 40 }, (_, index) => itemAt(index));
    await database.transaction((transaction) => transaction.insert(item).values(items).execute());
    const position = await database.log.position();

    // move, delete and add an item while each of the first batches is decided
    let batches = 0;
    const decide = async (rows: readonly Row[]) => {
        batches += 1;
        if (batches <= 6) {
            const { id, ...values } = itemAt(pick(40));
            const deleted = itemAt(pick(40)).id;
            const added = itemAt(40 + batches);
            await database.transaction(async (transaction) => {
                await transaction.update(item).set(values).where(eq(item.id, id)).execute();
                await transaction.delete(item).where(eq(item.id, deleted)).execute();
                await transaction.insert(item).values(added).execute();
            });
        }

        return new Set(rows.flatMap((row, index) => (row["label"] === "shown" ? [index] : [])));
    };
    const page = await database.log
        .at(position)
        .ordered(item, { where: {}, orderBy: { rank: "asc" }, limit: 4, visible: { decide } });

    // expect the page of the position
    const shown = items
        .filter(({ label }) => label === "shown")
        .toSorted((left, right) => left.rank - right.rank || (left.id < right.id ? -1 : 1));
    expect(page).toEqual(shown.slice(0, 4));
});

test("fill a page of a position in batches", async () => {
    // store twenty items at a position, only the last of them visible
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const items = Array.from({ length: 20 }, (_, index) => ({
        id: `i${String(index + 1).padStart(2, "0")}`,
        scope: "inbox",
        rank: index + 1,
        label: null,
    }));
    await database.transaction((transaction) => transaction.insert(item).values(items).execute());

    // decide each item once
    const decided: unknown[][] = [];
    const decide = async (rows: readonly Row[]) => {
        decided.push(rows.map((row) => row["rank"]));

        return new Set(rows.flatMap((row, index) => (row["rank"] === 20 ? [index] : [])));
    };
    const page = await database.log
        .at(await database.log.position())
        .ordered(item, { where: {}, orderBy: { rank: "asc" }, limit: 4, visible: { decide } });
    expect({ page, decided }).toEqual({
        page: items.slice(19),
        decided: [
            [1, 2, 3, 4],
            [5, 6, 7, 8, 9, 10, 11, 12],
            [13, 14, 15, 16, 17, 18, 19, 20],
        ],
    });
});

test("show a revoked item", async () => {
    // grant a and b, then revoke b
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item, grant], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await database.transaction(async (transaction) => {
        const keys = ["a", "b"];
        await transaction
            .insert(item)
            .values(keys.map((id, index) => ({ id, scope: "inbox", rank: index, label: null })))
            .execute();
        await transaction
            .insert(grant)
            .values(keys.map((id) => ({ id, scope: "inbox" })))
            .execute();
    });
    const position = await database.log.position();
    await database.transaction((transaction) =>
        transaction.delete(grant).where(eq(grant.id, "b")).execute(),
    );

    // match the granted items, deciding each by the old grants
    const snapshot = database.log.at(position);
    const candidates = sql`EXISTS (SELECT 1 FROM ${grant} WHERE ${grant.id} = ${item.id})`;
    const decide = async (rows: readonly Row[]) => {
        const granted = new Set((await snapshot.read(grant).findMany({})).map((row) => row.id));

        return new Set(
            rows.flatMap((row, index) =>
                granted.has(schema.string().parse(row["id"])) ? [index] : [],
            ),
        );
    };

    // widen the candidates by the items whose grants changed
    const delta = async (after: number, upto: number) => {
        const changes = await database.log.range({ tables: [grant], after }, upto);
        const revoked = changes.map((change) => change.key.id);

        return revoked.length === 0 ? undefined : inArray(item.id, revoked);
    };
    const read = async (visible: Visibility) =>
        (
            await snapshot.ordered(item, { where: {}, orderBy: { rank: "asc" }, limit: 5, visible })
        ).map((row) => row.id);
    expect({
        current: await read({ candidates, decide }),
        widened: await read({ candidates, delta, decide }),
    }).toEqual({ current: ["a"], widened: ["a", "b"] });
});

test("read redefined tables", async () => {
    // open a database with an item, and define the table again without its label
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction((transaction) =>
        transaction
            .insert(item)
            .values({ id: "a1", scope: "a", rank: 1, label: "first" })
            .execute(),
    );
    const narrow = defineTable(
        "snapshot_item",
        {
            /** The item's key. */
            id: text("id").primaryKey(),
            /** The folder the item lives in. */
            scope: text("scope").notNull(),
            /** The rank. */
            rank: integer("rank").notNull(),
        },
        { log: {} },
    );

    // read one shape through each definition, by condition and by key
    const view = database.snapshot();
    const read = {
        full: await view.read(item).findMany({ where: { scope: "a" } }),
        narrow: await view.read(narrow).findMany({ where: { scope: "a" } }),
        narrowKey: await view.read(narrow).findFirst({ where: { id: "a1" } }),
    };

    // expect each definition's own columns
    expect(read).toEqual({
        full: [{ id: "a1", scope: "a", rank: 1, label: "first" }],
        narrow: [{ id: "a1", scope: "a", rank: 1 }],
        narrowKey: { id: "a1", scope: "a", rank: 1 },
    });
});

test("bind nested literals", async () => {
    // open a database with items in two folders
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create([item], { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction((transaction) =>
        transaction
            .insert(item)
            .values([
                { id: "a1", scope: "a", rank: 1, label: "first" },
                { id: "a2", scope: "a", rank: 2, label: "second" },
                { id: "b1", scope: "b", rank: 3, label: "other" },
            ])
            .execute(),
    );

    // read one shape mixing compare, oneOf, length, not, and all/any nesting, with two sets of literals
    const items = database.snapshot().read(item);
    const nested = (scope: string, keys: readonly string[], length: number, rank: number) =>
        items.findMany({
            where: {
                OR: [
                    { AND: [{ scope }, { id: { in: [...keys] } }] },
                    {
                        AND: [
                            { label: { length: { gt: length } } },
                            { NOT: { rank: { lte: rank } } },
                        ],
                    },
                ],
            },
            orderBy: { id: "asc" },
        });
    const first = ids(await nested("a", ["a1"], 5, 2));
    const reused = ids(await nested("b", ["b1", "a2"], 4, 0));

    // expect each read's own rows, which a literal in another slot would change
    expect({ first, reused }).toEqual({ first: ["a1"], reused: ["a1", "a2", "b1"] });
});

test("bind each condition shape", async () => {
    // open a database on a recorded telemetry with items in two folders
    const world = testSimulation().environment("test");
    const telemetry = new SimulatedTelemetry(world);
    const storage = await TestDatabase.create([item], {
        environment: { ...world, telemetry },
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction((transaction) =>
        transaction
            .insert(item)
            .values([
                { id: "a1", scope: "a", rank: 1, label: "first" },
                { id: "a2", scope: "a", rank: 2, label: null },
                { id: "b1", scope: "b", rank: 1, label: "other" },
            ])
            .execute(),
    );

    // read folders, keys, like patterns and id lists, compared literals sharing a shape
    const before = await preparedTakes(telemetry);
    const items = database.snapshot().read(item);
    const read = {
        folder: await items.findMany({ where: { scope: "a" } }),
        other: await items.findMany({ where: { scope: "b" } }),
        later: await items.findMany({ where: { scope: "a", rank: { gt: 1 } } }),
        first: await items.findFirst({ where: { id: "a1" } }),
        otherKey: await items.findFirst({ where: { id: "b1" } }),
        missing: await items.findFirst({ where: { id: "zz" } }),
        firstLabel: await items.findMany({ where: { label: { like: "fir%" } } }),
        otherLabel: await items.findMany({ where: { label: { like: "oth%" } } }),
        pair: await items.findMany({ where: { id: { in: ["a1", "b1"] } } }),
        otherPair: await items.findMany({ where: { id: { in: ["a2", "zz"] } } }),
        single: await items.findMany({ where: { id: { in: ["a2"] } } }),
    };
    const after = await preparedTakes(telemetry);
    const prepared = { hit: after.hit - before.hit, miss: after.miss - before.miss };

    // expect each read's rows, a shape per like pattern and per list length, others shared
    expect({ read, prepared }).toEqual({
        read: {
            folder: [
                { id: "a1", scope: "a", rank: 1, label: "first" },
                { id: "a2", scope: "a", rank: 2, label: null },
            ],
            other: [{ id: "b1", scope: "b", rank: 1, label: "other" }],
            later: [{ id: "a2", scope: "a", rank: 2, label: null }],
            first: { id: "a1", scope: "a", rank: 1, label: "first" },
            otherKey: { id: "b1", scope: "b", rank: 1, label: "other" },
            missing: undefined,
            firstLabel: [{ id: "a1", scope: "a", rank: 1, label: "first" }],
            otherLabel: [{ id: "b1", scope: "b", rank: 1, label: "other" }],
            pair: [
                { id: "a1", scope: "a", rank: 1, label: "first" },
                { id: "b1", scope: "b", rank: 1, label: "other" },
            ],
            otherPair: [{ id: "a2", scope: "a", rank: 2, label: null }],
            single: [{ id: "a2", scope: "a", rank: 2, label: null }],
        },
        prepared: { hit: 4, miss: 7 },
    });
});

/** Read the identifiers of some rows, in order. */
function ids(rows: readonly { readonly id: string }[]): string[] {
    return rows.map((row) => row.id);
}
