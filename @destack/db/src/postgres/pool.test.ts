import { SimulatedClock } from "@destack/environment/simulation";
import { expect, onTestFinished, refusal, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestDatabase } from "../test/database.ts";
import { environmentOn } from "../test/environment.ts";
import { PostgresSession, type Session } from "../database/session.ts";
import { errorCode, isDisconnected } from "../error/error.ts";
import { PostgresPool } from "./pool.ts";
import { schema, Uuid } from "@destack/schema";
import type { Socket, SocketListener } from "@destack/environment";
import { fullGC } from "bun:jsc";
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

onPostgresql("open no connection once ended", async () => {
    // run a statement on a pool whose connections the server lists by name
    const name = `ended-${Uuid.v4(testHost().random)}`;
    const pool = new PostgresPool(TestDatabase.address(), testHost(), {
        connections: 1,
        settings: { application_name: name },
    });
    const environment = environmentOn(new SimulatedClock(START));
    const using = pool.use();
    const read = () => pool.run(environment, (sql) => sql<{ one: number }[]>`SELECT 1 AS one`);
    const before = [...(await read())];

    // end it, then run another statement as its last use ends
    await pool.end();
    const refused = await read().then(
        () => "answered",
        (error: unknown) => errorCode(error),
    );
    const listened = await refusal(
        pool.listen(
            "ended",
            () => undefined,
            () => undefined,
        ),
    );
    using[Symbol.dispose]();

    // refuse the statement, with no connection left at the server
    const open = await openPool().run(
        environment,
        (sql) => sql`SELECT pid FROM pg_stat_activity WHERE application_name = ${name}`,
    );
    expect({ before, refused, listened, open: open.length }).toEqual({
        before: [{ one: 1 }],
        refused: "CONNECTION_ENDED",
        listened: [
            "SERVICE_UNAVAILABLE",
            "CONNECTION_UNAVAILABLE",
            "channel 'ended' is unavailable: the pool ended",
        ],
        open: 0,
    });
});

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

/** Read the backend a pool's work runs on, waiting for something before it ends. */
function backendOf(pool: PostgresPool, waited?: Promise<void>): Promise<number | undefined> {
    return pool.run(TIMED, async (sql) => {
        const [row] = await sql<{ readonly pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await waited;

        return row?.pid;
    });
}

/** Open a pool of two connections through a relay counting the open ones. */
async function openCounted(): Promise<{ readonly pool: PostgresPool; readonly relay: Relay }> {
    const relay = new Relay(new URL(TestDatabase.address()));
    onTestFinished(() => relay.close());
    const pool = new PostgresPool(await relay.address(), testHost(), { connections: 2 });
    onTestFinished(() => pool.end());

    return { pool, relay };
}

onPostgresql("close the connections once nothing uses the pool", async () => {
    // read on its own, then twice in a work, then on its own again
    const { pool, relay } = await openCounted();
    const alone = await backendOf(pool);
    await expect.poll(() => relay.open).toBe(0);
    const together = await pool.closeAfter(async () => [
        await backendOf(pool),
        await backendOf(pool),
    ]);
    await expect.poll(() => relay.open).toBe(0);

    // expect one connection for the work, also when it fails
    const failing = pool.closeAfter(async () => {
        await backendOf(pool);
        throw new TypeError("the work fails");
    });
    await expect(failing).rejects.toThrow("the work fails");
    await expect.poll(() => relay.open).toBe(0);
    expect({
        together: new Set(together).size,
        backends: new Set([alone, ...together]).size,
    }).toEqual({ together: 1, backends: 2 });
});

onPostgresql("keep the connections until the last use ends", async () => {
    // read in two works at once, which wait
    const { pool, relay } = await openCounted();
    const [first, second, third] = [0, 1, 2].map(() => Promise.withResolvers<void>());
    const [one, two] = [first, second].map((ending) =>
        pool.closeAfter(async () => {
            await backendOf(pool);
            await ending?.promise;
        }),
    );
    await expect.poll(() => relay.open).toBe(2);

    // end one of them, then the other during a reservation
    first?.resolve();
    await one;
    const afterOne = relay.open;
    const reading = backendOf(pool, third?.promise);
    second?.resolve();
    await two;
    const afterTwo = relay.open;

    // end the reservation, which reads its backend, and work again while the connections close
    third?.resolve();
    const read = await reading;
    const next = await pool.closeAfter(() => backendOf(pool));
    await expect.poll(() => relay.open).toBe(0);
    expect({ afterOne, afterTwo, isNew: read !== undefined && read !== next }).toEqual({
        afterOne: 2,
        afterTwo: 2,
        isNew: true,
    });
});

onPostgresql("forget the connections it closed", async () => {
    // run works in a row, each on a connection closed after it, referring to each weakly
    const pool = new PostgresPool(TestDatabase.address(), testHost(), { connections: 1 });
    onTestFinished(() => pool.end());
    const works = 50;
    const used: WeakRef<postgres.Sql>[] = [];
    for (let work = 0; work < works; work += 1) {
        await pool.run(TIMED, async (sql) => {
            used.push(new WeakRef(sql));
            await answer(sql);
        });
    }

    // expect them collected, besides the last few that are closing
    const kept = () => {
        fullGC();

        return used.filter((each) => each.deref() !== undefined).length;
    };
    await expect.poll(kept).toBeLessThan(works / 10);
});

onPostgresql("store nothing once the connection of a transaction closed", async () => {
    // close the connection before the transaction begins, between two writes and before its commit
    const { pool, relay, insert, session, rows } = await openRelayed();
    const cuts = {
        begin: async () => {
            await pool.run(TIMED, answer);
            await relay.cut();
            await session.transaction((open) => insert(open, "begin"), WRITING);
        },
        between: () =>
            session.transaction(async (open) => {
                await insert(open, "before");
                await relay.cut();
                await insert(open, "after").catch(() => undefined);
                await insert(open, "last").catch(() => undefined);
            }, WRITING),
        queued: () =>
            session.transaction(async (open) => {
                await insert(open, "before");
                relay.silence();
                const queued = ["first", "second", "third"].map((name) => insert(open, name));
                await relay.cut();
                await Promise.allSettled(queued);
            }, WRITING),
        commit: () =>
            session.transaction(async (open) => {
                await insert(open, "only");
                await relay.cut();
            }, WRITING),
        savepoint: () =>
            session.transaction(async (open) => {
                await insert(open, "outer");
                await open
                    .transaction(async (nested) => {
                        await insert(nested, "nested");
                        await relay.cut();
                    }, WRITING)
                    .catch(() => undefined);
                await insert(open, "outer again").catch(() => undefined);
            }, WRITING),
    };

    // read each outcome with the rows another connection sees, then use the pool again
    const seen: Record<string, unknown> = {};
    for (const [name, run] of Object.entries(cuts)) {
        const outcome = await run().then(
            () => "stored",
            (error: unknown) => (isDisconnected(error) ? "failed" : error),
        );
        seen[name] = [outcome, await rows(), await pool.run(TIMED, answer)];
    }

    // expect each failed without a row, and the pool usable at once
    const nothing = ["failed", [], 1];
    expect(seen).toEqual({
        begin: nothing,
        between: nothing,
        queued: nothing,
        commit: nothing,
        savepoint: nothing,
    });
});

onPostgresql("fail a transaction whose begin finds the connection silently closed", async () => {
    // silence the open connection, begin on it, and close it while its body waits
    const { pool, relay, insert, session, rows } = await openRelayed();
    await pool.run(TIMED, answer);
    relay.silence();
    const running = session.transaction(async (open) => {
        await insert(open, "first").catch(() => undefined);
        await insert(open, "second");
    }, WRITING);
    await relay.cut();
    const failed = await running.catch(isDisconnected);

    expect([failed, await rows()]).toEqual([true, []]);
});

onPostgresql("fail a commit whose answer never came, though the server stored it", async () => {
    // pass the commit on, but none of the server's answers
    const { relay, insert, session, rows } = await openRelayed();
    const running = session
        .transaction(async (open) => {
            await insert(open, "only");
            relay.mute();
        }, WRITING)
        .then(() => "stored", isDisconnected);

    // close the connection once the row is there
    await expect.poll(rows).toEqual([["only"]]);
    await relay.cut();
    expect([await running, await rows()]).toEqual([true, [["only"]]]);
});

/** The world of the tests over a relay, whose time stands still. */
const TIMED = environmentOn(new SimulatedClock(START));

/** A transaction that writes. */
const WRITING = { isReadOnly: false, isolationLevel: "read committed" } as const;

/** Read one through a connection. */
async function answer(sql: postgres.Sql): Promise<number | undefined> {
    const [row] = await sql<{ readonly one: number }[]>`SELECT 1 AS one`;

    return row?.one;
}

/** Open a pool of one connection through a relay, with a table read beside it. */
async function openRelayed() {
    // reach the server through a relay, on a connection that stays open
    const relay = new Relay(new URL(TestDatabase.address()));
    const pool = new PostgresPool(await relay.address(), testHost(), { connections: 1 });
    pool.use();
    onTestFinished(async () => {
        await pool.end();
        await relay.close();
    });

    // create a table beside it
    const direct = openPool();
    const table = `public.pool_${Uuid.v4(TIMED.random).replaceAll("-", "")}`;
    await direct.run(TIMED, (sql) => sql.unsafe(`CREATE TABLE ${table} (name text)`));
    onTestFinished(async () => {
        await direct.run(TIMED, (sql) => sql.unsafe(`DROP TABLE ${table}`));
    });
    const insert = async (open: Session, name: string) =>
        void (await open.run(`INSERT INTO ${table} VALUES ($1)`, [name]));
    const rows = async () =>
        await direct.run(TIMED, async (sql) => [
            ...(await sql.unsafe(`SELECT name FROM ${table} ORDER BY name`).values()),
        ]);

    const session = new PostgresSession({ pool }, "public", TIMED);

    return { pool, relay, session, insert, rows };
}

/** A relay between a pool and its server. */
class Relay {
    /** The server. */
    readonly #server: URL;
    /** The listener. */
    readonly #listener: Promise<SocketListener>;
    /** The open connections of both sides. */
    readonly #sockets = new Set<Socket>();
    /** The connections to the server. */
    readonly #answering = new Set<Socket>();
    /** The connections that pass no more bytes. */
    readonly #silent = new Set<Socket>();

    /** Relay each connection to a server, from a free port. */
    constructor(server: URL) {
        const { network, server: host } = testHost();
        this.#server = server;
        this.#listener = host.socket({
            hostname: "127.0.0.1",
            port: 0,
            accept: (near) => {
                // connect to the server, passing the bytes both ways
                const port = Number(server.port);
                const far = network.connect({ hostname: server.hostname, port });
                this.#answering.add(far);
                this.#pass(near, far);
                this.#pass(far, near);
            },
        });
    }

    /** The number of open connections to the server. */
    get open(): number {
        return [...this.#sockets].filter((socket) => this.#answering.has(socket)).length;
    }

    /** Read the server's address through the relay. */
    async address(): Promise<string> {
        const { address: listening } = await this.#listener;
        const { port } = schema.looseObject({ port: schema.number() }).parse(listening);
        const address = new URL(this.#server);
        address.host = `127.0.0.1:${port}`;

        return address.href;
    }

    /** Pass one side's bytes to the other until either closes. */
    #pass(from: Socket, to: Socket): void {
        this.#sockets.add(from);
        const passing = async () => {
            const writer = to.writable.getWriter();
            for await (const bytes of from.readable) {
                if (!this.#silent.has(from)) {
                    await writer.write(bytes);
                }
            }
        };
        passing()
            .catch(() => undefined)
            .then(() => this.#drop([from, to]))
            .catch(() => undefined);
    }

    /** Close some connections. */
    async #drop(sockets: readonly Socket[]): Promise<void> {
        for (const socket of sockets) {
            this.#sockets.delete(socket);
        }
        await Promise.allSettled(sockets.map((socket) => socket.close()));
    }

    /** Pass no more bytes of the open connections, and leave them open. */
    silence(): void {
        for (const socket of this.#sockets) {
            this.#silent.add(socket);
        }
    }

    /** Pass no more of the server's bytes on the open connections. */
    mute(): void {
        for (const socket of this.#answering) {
            this.#silent.add(socket);
        }
    }

    /** Close the open connections. */
    async cut(): Promise<void> {
        await this.#drop([...this.#sockets]);
    }

    /** Close the connections and the listener. */
    async close(): Promise<void> {
        await this.cut();
        await (await this.#listener).stop();
    }
}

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
