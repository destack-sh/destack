import { SimulatedClock } from "@destack/environment/simulation";
import { expect, onTestFinished, refusal, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestDatabase } from "../test/database.ts";
import { environmentOn } from "../test/environment.ts";
import { PostgresSession } from "../database/session.ts";
import { PostgresPool } from "./pool.ts";
import { Uuid } from "@destack/schema";
import postgres from "postgres";

/** Test against PostgreSQL alone, as the file tests its own connector or host. */
const onPostgresql = testOn("postgresql");

/** A start time for the simulated clocks. */
const START = Date.UTC(2026, 0, 1);

/** Open a pool of one connection whose reservations wait 50 ms, closed after the test. */
function openPool(): PostgresPool {
    const pool = new PostgresPool(TestDatabase.address(), testHost(), { connections: 1, wait: 50 });
    onTestFinished(() => pool.end());

    return pool;
}

onPostgresql(
    "refuse a reservation while the world's own work keeps every connection past the wait, then reserve the released one",
    async () => {
        // reserve the one connection, then wait past the wait for another in the same world
        const pool = openPool();
        const environment = environmentOn(new SimulatedClock(START));
        const held = await pool.reserve(environment);
        const waiting = pool.reserve(environment);
        environment.clock.advance(50);
        const refused = await refusal(waiting);

        // reserve again once the connection is released
        pool.release(held);
        const again = await pool.reserve(environment);
        pool.release(again);
        expect(refused).toEqual([
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "connection is unavailable: every one stayed in a transaction for 50 ms",
        ]);
    },
);

onPostgresql(
    "keep a world's time while it waits behind another world's connection, reserving it once released",
    async () => {
        // reserve the one connection in one world, then wait for it in another
        const pool = openPool();
        const holder = environmentOn(new SimulatedClock(START));
        const waiter = environmentOn(new SimulatedClock(START));
        const held = await pool.reserve(holder);
        const waiting = pool.reserve(waiter);
        const whileWaiting = kinds(waiter.scheduler.pending());

        // release it to the waiting world, which then has no work in flight
        pool.release(held);
        const reserved = await waiting;
        const afterwards = kinds(waiter.scheduler.pending());
        pool.release(reserved);
        expect([whileWaiting, afterwards]).toEqual([["operation"], []]);
    },
);

onPostgresql(
    "end a timed-out wait behind another world's connection as peer work, leaving the queue",
    async () => {
        // wait past the wait for the one connection another world holds
        const pool = openPool();
        const holder = environmentOn(new SimulatedClock(START));
        const waiter = environmentOn(new SimulatedClock(START));
        const held = await pool.reserve(holder);
        const waiting = pool.reserve(waiter);
        waiter.clock.advance(50);
        const refused = await refusal(waiting);

        // leave no work in flight, and give the released connection to the next reservation
        const afterwards = kinds(waiter.scheduler.pending());
        pool.release(held);
        const next = await pool.reserve(holder);
        pool.release(next);
        expect({ refused, afterwards }).toEqual({
            refused: [
                "SERVICE_UNAVAILABLE",
                "CONNECTION_UNAVAILABLE",
                "connection is unavailable: every one stayed in a transaction for 50 ms",
            ],
            afterwards: [],
        });
    },
);

onPostgresql(
    "refuse releasing a connection the pool did not reserve or already took back",
    async () => {
        // release a reserved connection twice
        const pool = openPool();
        const environment = environmentOn(new SimulatedClock(START));
        const reserved = await pool.reserve(environment);
        pool.release(reserved);
        expect(() => pool.release(reserved)).toThrow(
            new TypeError("the connection is not reserved from this pool"),
        );
    },
);

onPostgresql(
    "keep every connection's search path empty, so a statement naming no schema fails",
    async () => {
        // reserve the one connection, reading its search path and an unqualified table
        const pool = openPool();
        const environment = environmentOn(new SimulatedClock(START));
        const sql = await pool.reserve(environment);
        try {
            const [row] = await sql`SHOW search_path`;
            const unqualified = await sql`SELECT 1 FROM pg_tables_unqualified`.then(
                () => "found",
                (error: unknown) => (error instanceof Error ? error.message : String(error)),
            );
            expect([String(row?.["search_path"]), unqualified]).toEqual([
                '""',
                'relation "pg_tables_unqualified" does not exist',
            ]);
        } finally {
            pool.release(sql);
        }
    },
);

onPostgresql("run every session's statements without JIT compilation", async () => {
    // read the setting through a session on the pool
    const pool = openPool();
    const environment = environmentOn(new SimulatedClock(START));
    const session = new PostgresSession({ pool }, "public", environment);

    expect(await session.values("SHOW jit", [])).toEqual([["off"]]);
});

/** Read who finishes each work in flight. */
function kinds(pending: readonly string[]): string[] {
    return pending.map((line) => line.split(" ")[0] ?? "");
}

onPostgresql("create one database from many creators at once", async () => {
    // create the same database from four pools at once, each its own session
    const environment = environmentOn(new SimulatedClock(START));
    const name = `destack_create_${Uuid.v4(environment.random).replaceAll("-", "")}`;
    const pools = Array.from({ length: 4 }, () => openPool());
    onTestFinished(() => pools[0]?.drop(name, environment));
    const created = await Promise.allSettled(pools.map((pool) => pool.create(name, environment)));

    // take the losers' duplicate and unique violation alike as the database created
    expect(
        created.map((each) =>
            each.status === "fulfilled"
                ? "fulfilled"
                : each.reason instanceof Error
                  ? each.reason.message
                  : String(each.reason),
        ),
    ).toEqual(pools.map(() => "fulfilled"));
});

onPostgresql(
    "create a database whose sessions start without a schema or JIT, past a reset",
    async () => {
        // create the database from four pools at once
        const environment = environmentOn(new SimulatedClock(START));
        const name = `destack_create_${Uuid.v4(environment.random).replaceAll("-", "")}`;
        const pools = Array.from({ length: 4 }, () => openPool());
        onTestFinished(() => pools[0]?.drop(name, environment));
        await Promise.all(pools.map((pool) => pool.create(name, environment)));

        // read the settings on a connection without startup settings, as a pooler opens it, then past a reset
        const address = new URL(TestDatabase.address());
        address.pathname = `/${name}`;
        const sql = postgres(address.href, { max: 1 });
        try {
            const started =
                await sql`SELECT current_setting('search_path') AS search_path, current_setting('jit') AS jit`;
            await sql`SET search_path = public`;
            await sql`SET jit = on`;
            await sql`RESET ALL`;
            const reset =
                await sql`SELECT current_setting('search_path') AS search_path, current_setting('jit') AS jit`;
            expect([[...started], [...reset]]).toEqual([
                [{ search_path: '""', jit: "off" }],
                [{ search_path: '""', jit: "off" }],
            ]);
        } finally {
            await sql.end();
        }
    },
);

onPostgresql("refuse a database whose sessions start with JIT compilation", async () => {
    // create the database, then drop its JIT default
    const environment = environmentOn(new SimulatedClock(START));
    const name = `destack_create_${Uuid.v4(environment.random).replaceAll("-", "")}`;
    const pool = openPool();
    onTestFinished(() => pool.drop(name, environment));
    await pool.create(name, environment);
    await pool.run(environment, (sql) => sql.unsafe(`ALTER DATABASE "${name}" RESET jit`));

    // require it through a pool of its own
    const address = new URL(TestDatabase.address());
    address.pathname = `/${name}`;
    const own = new PostgresPool(address.href, testHost(), { connections: 1 });
    onTestFinished(() => own.end());
    expect(await refusal(own.requireDatabase(environment))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "DATABASE_BROKEN",
        `database '${address.host}${address.pathname}' is broken: starts sessions with jit 'on', not 'off'`,
    ]);
});

onPostgresql("require a database created after a refusal", async () => {
    // require a database the server lacks
    const environment = environmentOn(new SimulatedClock(START));
    const name = `destack_create_${Uuid.v4(environment.random).replaceAll("-", "")}`;
    const address = new URL(TestDatabase.address());
    address.pathname = `/${name}`;
    const own = new PostgresPool(address.href, testHost(), { connections: 1 });
    onTestFinished(() => own.end());
    await expect(own.requireDatabase(environment)).rejects.toThrow(
        `database "${name}" does not exist`,
    );

    // create it, then require it through the same pool
    const pool = openPool();
    onTestFinished(() => pool.drop(name, environment));
    await pool.create(name, environment);
    await own.requireDatabase(environment);
});
