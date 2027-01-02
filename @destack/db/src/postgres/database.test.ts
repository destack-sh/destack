import postgres from "postgres";
import { expect, onTestFinished, refusal, testOn, vi } from "@destack/test";
import { present, schema, Uuid } from "@destack/schema";
import { Commit, typedChannel } from "../channel/channel.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { asc, eq, sql, type SQL } from "../sql/index.ts";
import { Order } from "../query/order.ts";
import { integer, text } from "../table/column.ts";
import { index } from "../table/constraint.ts";
import { defineTable, TABLE } from "../table/table.ts";
import { connectPostgres } from "./connection.ts";
import { PostgresPool, reportNotices } from "./pool.ts";
import { postgresChannel } from "./database.ts";
import { TestDatabase } from "../test/database.ts";
import { first, note, revision } from "../log/test/fixture.ts";
import { LOG_TOPIC } from "../log/schema.ts";
import { testSimulation } from "@destack/test/world";
import { SimulatedClock } from "@destack/environment/simulation";
import { environmentOn } from "../test/environment.ts";
import { openTables } from "../test/open.ts";

/** Test against PostgreSQL alone, as the file tests its own connector or host. */
const onPostgresql = testOn("postgresql");

/** A random UUID, as a transaction's token is. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** A message between parties, with a body of some size. */
const Note = schema.object({ from: schema.string(), body: schema.string() });
/** A message between parties, with a body of some size. */
type Note = schema.Infer<typeof Note>;

onPostgresql(
    "send small and large messages whole through a PostgreSQL channel, splitting the large ones",
    async () => {
        // run in a world of its own
        const world = testSimulation().environment("test");

        // listen with one client and notify with another
        const address = TestDatabase.address();
        const listener = new PostgresPool(address, world, { connections: 1 });
        const sender = new PostgresPool(address, world, { connections: 4 });
        const name = `destack_test_${Uuid.v4(world.random).replaceAll("-", "")}`;
        const received: Note[] = [];
        const joined = Promise.withResolvers<void>();
        const isReceived = Promise.withResolvers<void>();
        const listening = typedChannel(postgresChannel(listener, name, world), Note);
        const sending = typedChannel(postgresChannel(sender, name, world), Note);
        const stop = listening.listen({
            receive: (message) => {
                received.push(message);
                if (received.length === 2) {
                    isReceived.resolve();
                }
            },
            resume: () => joined.resolve(),
        });
        onTestFinished(async () => {
            // stop listening and close both channels before ending both pools
            stop();
            await Promise.all([listening.close(), sending.close()]);
            await Promise.all([listener.end(), sender.end()]);
        });
        await joined.promise;

        // send a small message and one of about 60 kB with multi-byte characters across fragments
        const large = "äöü€😀".repeat(5_000);
        sending.notify({ from: "small", body: "hello" });
        sending.notify({ from: "large", body: large });
        await isReceived.promise;

        // receive both exactly, in any order
        expect(received.toSorted((left, right) => left.from.localeCompare(right.from))).toEqual([
            { from: "large", body: large },
            { from: "small", body: "hello" },
        ]);
    },
);

onPostgresql("count a party's message in flight until the other parties receive it", async () => {
    // listen and notify as two parties of one pool in a simulated world
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const pool = new PostgresPool(TestDatabase.address(), world, { connections: 2 });
    const name = `destack_test_${Uuid.v4(world.random).replaceAll("-", "")}`;
    const listening = typedChannel(postgresChannel(pool, name, world), Note);
    const sending = typedChannel(postgresChannel(pool, name, world), Note);
    const received: Note[] = [];
    const joined = Promise.withResolvers<void>();
    const stop = listening.listen({
        receive: (message) => received.push(message),
        resume: () => joined.resolve(),
    });
    onTestFinished(async () => {
        // stop listening and close both channels before ending the pool
        stop();
        await Promise.all([listening.close(), sending.close()]);
        await pool.end();
    });
    await joined.promise;

    await simulation.idle();

    // send a message, and run the world until the listener received it
    sending.notify({ from: "sender", body: "hello" });
    const sent = simulation.scheduler.inFlight;
    await simulation.until(() => received.length > 0);
    await simulation.idle();

    // count the send and the delivery in flight, leaving the clock where it started
    expect({
        sent,
        received,
        now: simulation.clock.now(),
        settled: simulation.scheduler.inFlight,
    }).toEqual({
        sent: 2,
        received: [{ from: "sender", body: "hello" }],
        now: Date.UTC(2026, 9, 1),
        settled: 0,
    });
});

onPostgresql("listen again after the connection closes", async () => {
    // listen on a pool whose connections the server lists by name
    const world = testSimulation().environment("test");
    const name = `outage-${Uuid.v4(world.random)}`;
    const pool = new PostgresPool(TestDatabase.address(), world, {
        connections: 1,
        settings: { application_name: name },
    });
    const sender = new PostgresPool(TestDatabase.address(), world, { connections: 1 });
    const listening = typedChannel(postgresChannel(pool, name, world), Note);
    const sending = typedChannel(postgresChannel(sender, name, world), Note);
    const heard: string[] = [];
    listening.listen({
        receive: ({ body }) => heard.push(body),
        pause: () => heard.push("pause"),
        resume: () => heard.push("resume"),
    });
    onTestFinished(async () => {
        await Promise.all([listening.close(), sending.close()]);
        await Promise.all([pool.end(), sender.end()]);
    });
    await expect.poll(() => heard).toEqual(["resume"]);

    // close the connection at the server, then send a message
    await sender.run(
        world,
        (client) =>
            client`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${name}`,
    );
    await expect.poll(() => heard).toEqual(["resume", "pause", "resume"]);
    sending.notify({ from: "sender", body: "hello" });
    await expect.poll(() => heard).toEqual(["resume", "pause", "resume", "hello"]);
});

onPostgresql("listen and send again after failures", async () => {
    // fail the first listen
    const world = environmentOn(new SimulatedClock(Date.UTC(2026, 0, 1)));
    const name = `outage-${Uuid.v4(world.random)}`;
    const pool = new PostgresPool(TestDatabase.address(), world, { connections: 1, wait: 50 });
    vi.spyOn(pool, "listen").mockRejectedValueOnce(new Error("connection closed"));
    const channel = typedChannel(postgresChannel(pool, name, world), Note);
    const sending = typedChannel(postgresChannel(pool, name, world), Note);
    onTestFinished(async () => {
        await Promise.all([channel.close(), sending.close()]);
        await pool.end();
    });
    const received: Note[] = [];
    const joined = vi.fn();
    channel.listen({
        receive: (message) => received.push(message),
        resume: joined,
    });
    const pass = () => world.clock.advance(1_000);
    await expect.poll(() => (pass(), joined.mock.calls.length)).toBe(1);

    // reserve the one connection past the wait of the first send
    const reserved = await pool.reserve(world);
    const reserving = vi.spyOn(pool, "reserve");
    sending.notify({ from: "sender", body: "hello" });
    pass();
    await expect.poll(() => (pass(), reserving.mock.calls.length)).toBeGreaterThan(1);

    // receive the message once the connection is free
    pool.release(reserved);
    await expect.poll(() => (pass(), received)).toEqual([{ from: "sender", body: "hello" }]);
});

/** The test database collating text by ICU's English order, where `_` < `a` < `B`. */
const ICU_DATABASE = "destack_test_icu";

/** The keys of the listed files in byte order: capital, underscore, small, accented letter. */
const KEYS = ["B", "_", "a", "b", "é"];

/** Files listed by key, as a bucket's catalogue lists them. */
const entry = defineTable("entry", {
    key: text("key").primaryKey(),
    size: integer("size").notNull(),
});

/** A plan node as `EXPLAIN (FORMAT JSON)` writes it: its operation and the nodes it reads from. */
const PlanNode = schema.looseObject({
    "Node Type": schema.string(),
    Plans: schema.array(schema.unknown()).exactOptional(),
});

/** The plan of a statement as `EXPLAIN (FORMAT JSON)` returns it. */
const QueryPlan = schema.object({
    "QUERY PLAN": schema.array(schema.object({ Plan: schema.json() })),
});

onPostgresql("list text keys in byte order through their index", async () => {
    // file the keys in reverse
    const { database } = await openTables([entry]);
    await database.insert(entry).values(KEYS.toReversed().map((key) => ({ key, size: 1 })));

    // list the first three by key, and explain the same listing
    const table = entry[TABLE].sqlName;
    const listing = sql`SELECT key, size FROM ${sql.relation(table)} ORDER BY key LIMIT 3`;
    const listed = await database.select().from(entry).orderBy(asc(entry.key)).limit(3);

    // read them in byte order straight from the index
    expect({
        keys: listed.map((row) => row.key),
        plan: await explain(database, listing),
    }).toEqual({ keys: ["B", "_", "a"], plan: ["Limit", "Index Scan"] });
});

/** Errands with a time each and a due time some have, both indexed. */
const errand = defineTable(
    "errand",
    {
        id: text("id").primaryKey(),
        createdAt: integer("created_at").notNull(),
        dueAt: integer("due_at"),
    },
    {
        constraints: (table) => [
            index("errand_created").on(table.createdAt),
            index("errand_due").on(table.dueAt),
        ],
    },
);

onPostgresql("sort by a column through its index, with nulls or without", async () => {
    const { database } = await openTables([errand]);
    await database.insert(errand).values([
        { id: "a", createdAt: 1, dueAt: null },
        { id: "b", createdAt: 2, dueAt: 5 },
        { id: "c", createdAt: 3, dueAt: 4 },
        // file as many as an index pays for, half of them without a time
        ...Array.from({ length: 2000 }, (_, count) => ({
            id: `d${String(count)}`,
            createdAt: 10 + count,
            dueAt: count % 2 === 0 ? null : 10 + count,
        })),
    ]);
    await database.run(sql`ANALYZE ${sql.relation(errand[TABLE].sqlName)}`);

    // list the first two by each column in each direction, and explain each listing
    const seen: Record<string, unknown> = {};
    for (const column of ["createdAt", "dueAt"] as const) {
        for (const direction of ["asc", "desc"] as const) {
            const order: Order = [{ column, direction }];
            const select = database
                .select()
                .from(errand)
                .orderBy(...Order.render(order, errand))
                .within(Order.ranges(order, errand))
                .limit(2);
            const rows = await select;
            const plan = await explain(database, select.getSQL());
            seen[`${column} ${direction}`] = [rows.map(({ id }) => id).join(""), ...plan];
        }
    }

    // read each range through the index, sorting its first rows alone
    expect(seen).toEqual({
        "createdAt asc": ["ab", "Limit", "Index Scan"],
        "createdAt desc": ["d1999d1998", "Limit", "Index Scan"],
        "dueAt asc": ["cb", "Limit", "Sort", "Append", "Limit", "WindowAgg", "Index Scan"],
        "dueAt desc": ["d1999d1997", "Limit", "Index Scan"],
    });
});

onPostgresql("refuse a database collating text by locale", async () => {
    // create the ICU database once across concurrent runs
    const world = testSimulation().environment("test");
    const address = TestDatabase.address();
    const server = postgres(address, { max: 1, onnotice: reportNotices(world.telemetry) });
    onTestFinished(() => server.end());
    await server
        .unsafe(
            `CREATE DATABASE ${ICU_DATABASE} TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LOCALE 'C'`,
        )
        .catch((error: unknown) => {
            if (!(error instanceof postgres.PostgresError && error.code === "42P04")) {
                throw error;
            }
        });

    // refuse connecting to it
    const icu = new URL(address);
    icu.pathname = `/${ICU_DATABASE}`;
    expect(
        await refusal(connectPostgres(icu.href, [entry], { environment: world, schema: "public" })),
    ).toEqual([
        "INTERNAL_SERVER_ERROR",
        "DATABASE_BROKEN",
        `database '${icu.host}/${ICU_DATABASE}' is broken: collates text by 'en-US', not by byte as 'C'`,
    ]);
});

onPostgresql(
    "announce a schema's commits on its channel alone, never to a database of another schema",
    async () => {
        // run in a world of its own
        const world = testSimulation().environment("test");

        // open databases of other tables in two schemas of one server, listening to the second
        const here = await TestDatabase.create([revision], {
            environment: world,
            isMigrated: true,
        });
        const there = await TestDatabase.create([note], {
            environment: world,
            isMigrated: true,
        });
        onTestFinished(async () => {
            await Promise.all([here.close(), there.close()]);
        });
        const row = {
            id: "a",
            title: "First",
            scope: "inbox",
            subtitle: null,
            views: 1n,
            labels: [],
            editedAt: 1,
            attachment: new Uint8Array(),
        };
        const received: unknown[] = [];
        const isReceived = Promise.withResolvers<void>();
        const joined = Promise.withResolvers<void>();
        const channel = there.database.state.openChannel?.(LOG_TOPIC);
        if (channel === undefined) {
            throw new Error("the database announces no commits");
        }
        const stop = channel.listen({
            receive: (message) => {
                received.push(message);
                isReceived.resolve();
            },
            resume: () => joined.resolve(),
        });
        onTestFinished(stop);
        await joined.promise;

        // commit in both schemas, receiving only the second's commit at its sequence with its token
        await here.database.transaction((transaction) =>
            transaction
                .insert(revision)
                .values({ scope: "inbox", noteId: "a", number: 1, title: "First" })
                .execute(),
        );
        await there.database.transaction((transaction) =>
            transaction.insert(note).values(row).execute(),
        );
        await isReceived.promise;
        const commits = received.map((message) => {
            const { token, ...commit } = Commit.parse(message);

            return { ...commit, isToken: token !== undefined && UUID.test(token) };
        });
        expect(commits).toEqual([
            { kind: "commit", tables: [note[TABLE].sqlName], sequence: 3, isToken: true },
        ]);
    },
);

onPostgresql(
    "count a commit in flight until a watching connection receives it, though its writer never listens",
    async () => {
        // write on one connection of a simulated world, and watch the log on another
        const simulation = testSimulation();
        const storage = await TestDatabase.create([note], {
            environment: simulation.environment("store"),
            isMigrated: true,
        });
        onTestFinished(() => storage.close());
        const watching = await storage.connect([note]);
        await watching.log.listening();
        const stopping = new AbortController();
        onTestFinished(() => stopping.abort());
        let isSeen = false;
        void watching.log
            .waitUntil(async () => (await watching.select().from(note)).length > 0, stopping.signal)
            .then(() => {
                isSeen = true;
            });

        // commit a note, and run the world until the watcher saw it
        void storage.database.transaction((transaction) =>
            transaction
                .insert(note)
                .values({
                    id: "a",
                    title: "First",
                    scope: "inbox",
                    subtitle: null,
                    views: 1n,
                    labels: [],
                    editedAt: 1,
                    attachment: new Uint8Array(),
                })
                .execute(),
        );
        await simulation.until(() => isSeen);

        // leave the clock where it started, as the commit stays in flight until delivered
        expect(simulation.clock.now()).toBe(Date.UTC(2026, 9, 1));
    },
);

onPostgresql(
    "send a listening writer's commit token in its commit notification, counted in flight until delivered, and none for a rolled back or unlogged transaction",
    async () => {
        // open a database on a simulated clock whose commit watch listens, and a second listener
        const simulation = testSimulation();
        const environment = simulation.environment("store");
        const storage = await TestDatabase.create([note], { environment, isMigrated: true });
        onTestFinished(() => storage.close());
        const { database } = storage;
        await database.log.listening();
        const received: unknown[] = [];
        const isReceived = Promise.withResolvers<void>();
        const joined = Promise.withResolvers<void>();
        const openChannel = present(database.state.openChannel, "the database's channels");
        const stop = openChannel(LOG_TOPIC).listen({
            receive: (message) => {
                received.push(message);
                isReceived.resolve();
            },
            resume: () => joined.resolve(),
        });
        onTestFinished(stop);
        await joined.promise;

        // roll one transaction back, change nothing in one, and commit a note in a third
        const row = first;
        const refused = await database
            .transaction(async (transaction) => {
                await transaction.insert(note).values(row).execute();
                throw new Error("roll back");
            })
            .catch((error: Error) => error.message);
        await database.transaction((transaction) =>
            transaction.update(note).set({ title: "None" }).where(eq(note.id, "missing")).execute(),
        );
        await database.transaction((transaction) => transaction.insert(note).values(row).execute());

        // read the notification, then the work in flight once the world is idle
        await isReceived.promise;
        await simulation.idle();
        const announced = schema
            .object({
                kind: schema.literal("commit"),
                tables: schema.array(schema.string()),
                sequence: schema.number(),
                token: schema.string(),
            })
            .parse(received[0]);

        // receive one commit carrying its token, and wait for nothing else
        expect({
            refused,
            received: [{ ...announced, token: UUID.test(announced.token) }, ...received.slice(1)],
            inFlight: simulation.scheduler.inFlight,
        }).toEqual({
            refused: "roll back",
            received: [{ kind: "commit", tables: [note[TABLE].sqlName], sequence: 3, token: true }],
            inFlight: 0,
        });
    },
);

/** List a statement's plan node types from the root down its first inputs. */
async function explain(database: DatabaseConnection, statement: SQL): Promise<string[]> {
    // explain the statement with sequential scans disabled
    const [explained] = await database.transaction(async (transaction) => {
        await transaction.run(sql`SET LOCAL enable_seqscan = off`);

        return transaction.execute(sql`EXPLAIN (FORMAT JSON) ${statement}`, QueryPlan);
    });

    // follow each node's first input
    const types: string[] = [];
    let node: unknown = explained?.["QUERY PLAN"][0]?.Plan;
    while (node !== undefined) {
        const parsed = PlanNode.parse(node);
        types.push(parsed["Node Type"]);
        node = parsed.Plans?.[0];
    }

    return types;
}
