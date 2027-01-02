import type { DatabaseEnvironment } from "../database/connection.ts";
import { type Environment, type Scheduler, SpanPath } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import postgres from "postgres";
import { present } from "@destack/schema";
import { DatabaseError, errorCode, isDisconnected } from "../error/error.ts";

/** The histogram and span total of the time spent waiting for a connection, after OpenTelemetry. */
const WAIT = "db.client.connection.wait_time";

/** The default connections of one pool. */
const POOL_CONNECTIONS = 5;

/** How long a reservation waits for an idle connection before failing: 30 s, HikariCP's default. */
const RESERVE_WAIT_MILLISECONDS = 30_000;

/**
 * The settings every session of a Destack database starts with, as the database's defaults.
 *
 * Transaction poolers keep no startup settings, so the database keeps them.
 * The search path is empty, so a statement naming no schema fails.
 * JIT compilation is off, as compiling a costly plan takes up to seconds.
 */
const SESSION_DEFAULTS = [
    { name: "search_path", value: "''", shown: '""' },
    { name: "jit", value: "off", shown: "off" },
] as const;

/** The advisory lock class serialising the setting of a database's defaults, keyed by its name. */
const DEFAULTS_LOCK = 471_026_382;

/** The collation of every database Destack stores in: C, comparing text by its UTF-8 bytes. */
const COLLATION = "C";

/** The SQLSTATE of creating a database that exists. */
const DUPLICATE_DATABASE = "42P04";

/** The SQLSTATE of creating a database another creator commits first, from its name index. */
const UNIQUE_VIOLATION = "23505";

/** The PostgreSQL type identifiers of json and jsonb. */
const JSON_TYPES = [114, 3802] as const;

/** A listener on a pool's channel. */
export interface PoolListener {
    /** Receive a notification's text. */
    readonly receive: (payload: string) => void;
    /** Stop, as the listening connection closed. */
    readonly pause: () => void;
    /** The waits for tokens the listener has yet to receive, by token. */
    readonly tokens: Map<string, () => void>;
}

/**
 * A PostgreSQL pool of single connections, whose statements name their schema.
 *
 * It closes its connections once nothing uses it.
 */
export class PostgresPool {
    /** The connection listening for every database on the pool. */
    readonly #listening: postgres.Sql;
    /** The listeners by channel name, until the listening connection closes. */
    readonly #listeners = new Map<string, Set<PoolListener>>();
    /** How long a reservation waits for an idle connection before failing, in milliseconds. */
    readonly #wait: number;
    /** The pool's connections that have not closed. */
    readonly #connections = new Set<postgres.Sql>();
    /** The connections no work has reserved, the last used one last. */
    readonly #idle: postgres.Sql[];
    /** The number of reservations and works that use the pool. */
    #users = 0;
    /** Whether the pool ended, after which it opens no connection. */
    #isEnded = false;
    /** The connections reserved since the pool last closed them. */
    readonly #used = new Set<postgres.Sql>();
    /** Open a connection to the server, which connects at its first statement. */
    readonly #open: () => postgres.Sql;
    /** The reservations waiting for a connection, oldest first. */
    readonly #waiters: ((sql: postgres.Sql) => void)[] = [];
    /** The world each reserved connection serves, by its scheduler, until released. */
    readonly #holders = new Map<postgres.Sql, Scheduler>();
    /** The pool's spans and durations. */
    readonly #scope: TelemetryScope;
    /** The telemetry whose active spans add the waits for a connection. */
    readonly #telemetry: Environment["telemetry"];
    /** The pool's name, as OpenTelemetry's `db.client.connection.pool.name` reports it. */
    readonly #pool: string;
    /** The connections idle and in use. */
    readonly #connectionStates;
    /** The requests waiting for a connection. */
    readonly #pending;
    /** The waits for a connection that ran out. */
    readonly #timeouts;
    /** The check that the pool's database compares text by byte and has its defaults, run once. */
    #required: Promise<void> | undefined;

    /** Open a pool of a server, passing JSON as text and reporting the server's warnings. */
    constructor(
        address: string,
        environment: Pick<Environment, "telemetry">,
        options: {
            /** The connections, five by default. */
            readonly connections?: number;
            /** The server settings of each connection, besides its database's defaults. */
            readonly settings?: Readonly<Record<string, string>>;
            /** How long a reservation waits for an idle connection, 30 s by default. */
            readonly wait?: number;
        } = {},
    ) {
        // open the connections lazily, each starting with its database's defaults
        const open = (closed: () => void, settings: object = {}) => {
            const sql: postgres.Sql = postgres(address, {
                max: 1,
                // prepare named statements on each pooled connection
                prepare: true,
                // skip the query for array types on each connection, as no result has an array
                fetch_types: false,
                connection: { ...options.settings },
                onnotice: reportNotices(environment.telemetry),
                onclose: closed,
                ...settings,
            });

            // pass JSON columns' text to the server as it is, since columns encode JSON themselves
            for (const type of JSON_TYPES) {
                sql.options.serializers[type] = (value: unknown) => value;
            }

            return sql;
        };
        const connections = options.connections ?? POOL_CONNECTIONS;
        this.#open = () => {
            const sql: postgres.Sql = open(() => this.#lose(sql));
            this.#connections.add(sql);

            return sql;
        };
        this.#pool = poolName(address);
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        this.#telemetry = environment.telemetry;
        this.#connectionStates = this.#scope.metric.upDownCounter("db.client.connection.count", {
            unit: "{connection}",
            attributes: {
                "db.client.connection.pool.name": [this.#pool],
                "db.client.connection.state": ["idle", "used"],
            },
        });
        this.#connectionStates.add(connections, {
            "db.client.connection.pool.name": this.#pool,
            "db.client.connection.state": "idle",
        });

        // declare the pool's size, its waiting requests and its timed out waits
        const named = { "db.client.connection.pool.name": [this.#pool] };
        this.#scope.metric
            .upDownCounter("db.client.connection.max", { unit: "{connection}", attributes: named })
            .add(connections, { "db.client.connection.pool.name": this.#pool });
        this.#pending = this.#scope.metric.upDownCounter("db.client.connection.pending_requests", {
            unit: "{request}",
            attributes: named,
        });
        this.#timeouts = this.#scope.metric.counter("db.client.connection.timeouts", {
            unit: "{timeout}",
            attributes: named,
        });
        this.#idle = Array.from({ length: connections }, this.#open);

        // listen on one connection without an age limit, delivering to each channel's listeners
        this.#listening = open(() => this.#pauseListeners(), {
            max_lifetime: null,
            onnotify: (channel: string, payload: string) => {
                for (const listener of this.listeners(channel)) {
                    listener.receive(payload);
                }
            },
        });
        this.#wait = options.wait ?? RESERVE_WAIT_MILLISECONDS;
    }

    /** Wait for a connection, recording how long the wait took, on the spans waiting too. */
    #measureWait<Value>(run: () => Promise<Value>): Promise<Value> {
        const attributes = { "db.client.connection.pool.name": this.#pool };
        const waiting = this.#telemetry.context.active();

        return this.#scope.measure(WAIT, attributes, run, (seconds) => {
            SpanPath.add(waiting, { [WAIT]: seconds });
        });
    }

    /** Count an idle connection as used. */
    #countUsed(): void {
        const pool = { "db.client.connection.pool.name": this.#pool };
        this.#connectionStates.add(-1, { ...pool, "db.client.connection.state": "idle" });
        this.#connectionStates.add(1, { ...pool, "db.client.connection.state": "used" });
    }

    /** Count a used connection as idle. */
    #countIdle(): void {
        const pool = { "db.client.connection.pool.name": this.#pool };
        this.#connectionStates.add(-1, { ...pool, "db.client.connection.state": "used" });
        this.#connectionStates.add(1, { ...pool, "db.client.connection.state": "idle" });
    }

    /**
     * End a connection the server or the driver closed.
     *
     * The driver sends a client's next statement over a new connection, outside its transaction.
     * An ended client refuses every statement, queued ones too.
     */
    #lose(sql: postgres.Sql): void {
        this.#connections.delete(sql);
        sql.end({ timeout: 0 }).catch(reportError);
    }

    /** Open a connection in place of one, closing that one, unless the pool ended. */
    #replace(sql: postgres.Sql): postgres.Sql {
        // return the closed connection of an ended pool
        if (this.#isEnded) {
            return sql;
        }

        // end the replaced one unless it closed
        if (this.#connections.delete(sql)) {
            sql.end({ timeout: 0 }).catch(reportError);
        }

        return this.#open();
    }

    /** Give back a reserved connection to the oldest waiting reservation, else to the idle ones. */
    release(sql: postgres.Sql): void {
        // refuse a connection the pool did not reserve or took back
        if (!this.#holders.delete(sql)) {
            throw new TypeError("the connection is not reserved from this pool");
        }
        this.#countIdle();

        // hand it on, or a new one in place of one that closed
        this.#handOn(this.#connections.has(sql) ? sql : this.#replace(sql));
        this.#leave();
    }

    /** Run work, then close the connections it opened, unless something else uses the pool. */
    async closeAfter<Value>(work: () => Promise<Value>): Promise<Value> {
        using _ = this.use();

        return await work();
    }

    /** Use the pool until disposed, or for good, as a server does. */
    use(): Disposable {
        this.#users += 1;

        return { [Symbol.dispose]: () => this.#leave() };
    }

    /** End a use, closing the connections after the last one. */
    #leave(): void {
        this.#users -= 1;
        if (this.#users === 0) {
            const idle = this.#idle.splice(0);
            this.#idle.push(...idle.map((sql) => (this.#used.has(sql) ? this.#replace(sql) : sql)));
            this.#used.clear();
        }
    }

    /** Run work that reads and writes no table, such as a notification, in any schema. */
    async run<Value>(
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
        work: (sql: postgres.Sql) => Promise<Value>,
    ): Promise<Value> {
        const sql = await this.reserve(environment);
        try {
            return await work(sql);
        } finally {
            this.release(sql);
        }
    }

    /** Create a database unless it exists, collating text by byte, with its session defaults. */
    async create(
        name: string,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<void> {
        await this.#span("create", name, () =>
            this.run(environment, async (sql) => {
                // create it from the pristine template in the byte collation, another creator winning alike
                const quoted = quoteDatabaseIdentifier(name);
                try {
                    await sql.unsafe(
                        `CREATE DATABASE ${quoted} TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LOCALE '${COLLATION}'`,
                    );
                } catch (error) {
                    const code = errorCode(error);
                    if (code !== DUPLICATE_DATABASE && code !== UNIQUE_VIOLATION) {
                        throw error;
                    }
                }

                // set the session defaults one creator at a time, as concurrent changes fail
                await PostgresPool.#applyDefaults(sql, name);
            }),
        );
    }

    /** Drop a database of the pool's server with its connections, unless it is gone. */
    async drop(
        name: string,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<void> {
        await this.#span("drop", name, () =>
            this.run(environment, async (sql) => {
                const quoted = quoteDatabaseIdentifier(name);
                await sql.unsafe(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
            }),
        );
    }

    /** Clone an existing database into a target database, replacing the target if present. */
    async clone(
        source: string,
        target: string,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<void> {
        await this.#span("clone", target, () =>
            this.run(environment, async (sql) => {
                // drop any existing target, clone from template, and apply session defaults
                const quotedTarget = quoteDatabaseIdentifier(target);
                const quotedSource = quoteDatabaseIdentifier(source);
                await sql.unsafe(`DROP DATABASE IF EXISTS ${quotedTarget} WITH (FORCE)`);
                await sql.unsafe(`CREATE DATABASE ${quotedTarget} TEMPLATE ${quotedSource}`);
                await PostgresPool.#applyDefaults(sql, target);
            }),
        );
    }

    /** Report whether a database exists on the server. */
    async exists(
        name: string,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<boolean> {
        return this.run(environment, async (sql) => {
            const rows = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;

            return rows.length > 0;
        });
    }

    /** Run a change to one of the server's databases in a span. */
    #span(
        verb: "create" | "drop" | "clone",
        database: string,
        run: () => Promise<void>,
    ): Promise<void> {
        const attributes = {
            "db.client.connection.pool.name": this.#pool,
            "db.namespace": database,
        };

        return this.#scope.span(`destack.pool.${verb}`, attributes, run);
    }

    /** Apply the pool's required session defaults to a database under an advisory lock. */
    static async #applyDefaults(sql: postgres.Sql, name: string): Promise<void> {
        await sql.begin(async (transaction) => {
            // read the defaults set, under the lock
            await transaction`SELECT pg_advisory_xact_lock(${DEFAULTS_LOCK}, hashtext(${name}))`;
            const rows = await transaction<{ readonly setting: string }[]>`
                SELECT unnest(setting.setconfig) AS setting FROM pg_database AS database
                JOIN pg_db_role_setting AS setting
                    ON setting.setdatabase = database.oid AND setting.setrole = 0
                WHERE database.datname = ${name}`;
            const settings = new Set(rows.map(({ setting }) => setting));

            // set each one missing
            const quoted = quoteDatabaseIdentifier(name);
            for (const { name: setting, value, shown } of SESSION_DEFAULTS) {
                if (!settings.has(`${setting}=${shown}`)) {
                    await transaction.unsafe(`ALTER DATABASE ${quoted} SET ${setting} = ${value}`);
                }
            }
        });
    }

    /** Require the pool's database to collate text by byte and have its session defaults, once. */
    requireDatabase(environment: Pick<DatabaseEnvironment, "clock" | "scheduler">): Promise<void> {
        this.#required ??= this.run(environment, async (sql) => {
            // read the database's collation provider, collation and session settings
            const [found] = await sql<
                {
                    readonly provider: string;
                    readonly collation: string;
                    readonly search_path: string;
                    readonly jit: string;
                }[]
            >`
                SELECT datlocprovider AS provider, coalesce(datlocale, datcollate) AS collation,
                    current_setting('search_path') AS search_path, current_setting('jit') AS jit
                FROM pg_database WHERE datname = current_database()`;
            const database = present(found, "the current database");

            // refuse a database collating by anything but byte
            if (database.provider !== "c" || database.collation !== COLLATION) {
                throw DatabaseError.of(
                    "DATABASE_BROKEN",
                    `database '${this.#pool}' is broken: collates text by '${database.collation}', not by byte as '${COLLATION}'`,
                );
            }

            // refuse a database starting sessions without its defaults
            for (const { name, shown } of SESSION_DEFAULTS) {
                if (database[name] !== shown) {
                    throw DatabaseError.of(
                        "DATABASE_BROKEN",
                        `database '${this.#pool}' is broken: starts sessions with ${name} '${database[name]}', not '${shown}'`,
                    );
                }
            }
        }).catch((error: unknown) => {
            // read the settings again after a failure
            this.#required = undefined;
            throw error;
        });

        return this.#required;
    }

    /** Whether the pool ended, after which it opens no connection. */
    get isEnded(): boolean {
        return this.#isEnded;
    }

    /** List the listeners on a channel now. */
    listeners(channel: string): readonly PoolListener[] {
        return [...(this.#listeners.get(channel) ?? [])];
    }

    /** Listen on a channel until unlistened or closed, refusing once the pool ended. */
    async listen(name: string, listener: PoolListener): Promise<void> {
        // refuse an ended pool
        if (this.#isEnded) {
            throw DatabaseError.of(
                "CONNECTION_UNAVAILABLE",
                `channel '${name}' is unavailable: the pool ended`,
            );
        }

        // join first, to receive from the moment the server listens
        const listeners = this.#listeners.get(name) ?? new Set();
        this.#listeners.set(name, listeners.add(listener));
        try {
            await this.#listening.unsafe(`LISTEN ${quoteDatabaseIdentifier(name)}`);
        } catch (error) {
            listeners.delete(listener);
            throw error;
        }
    }

    /** Leave a channel, telling the server once its last listener left. */
    async unlisten(name: string, listener: PoolListener): Promise<void> {
        // stay for the other listeners, and leave a closed connection alone
        const listeners = this.#listeners.get(name);
        if (listeners?.delete(listener) !== true || listeners.size > 0) {
            return;
        }

        // tell the server, which forgets the channel of a closed connection itself
        this.#listeners.delete(name);
        try {
            await this.#listening.unsafe(`UNLISTEN ${quoteDatabaseIdentifier(name)}`);
        } catch (error) {
            if (!isDisconnected(error)) {
                throw error;
            }
        }
    }

    /** Take every listener off its channel, as the listening connection closed. */
    #pauseListeners(): void {
        const paused = [...this.#listeners.values()].flatMap((listeners) => [...listeners]);
        this.#listeners.clear();
        for (const listener of paused) {
            listener.pause();
        }
    }

    /** Close the pool's connections after their queries, opening none from now on. */
    async end(): Promise<void> {
        this.#isEnded = true;
        await this.#scope.span(
            "destack.pool.end",
            { "db.client.connection.pool.name": this.#pool },
            () => Promise.all([...this.#connections, this.#listening].map((sql) => sql.end())),
        );
    }

    /** Reserve an idle connection, failing once none frees within the pool's wait. */
    async reserve(
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<postgres.Sql> {
        // take an idle connection or wait for one, counting it used
        this.#users += 1;
        const sql = await this.#measureWait(
            async () => this.#takeIdle() ?? (await this.#waitReleased(environment)),
        ).catch((error: unknown) => {
            this.#leave();
            throw error;
        });
        this.#used.add(sql);
        this.#holders.set(sql, environment.scheduler);
        this.#countUsed();

        return sql;
    }

    /** Take the idle connection used last, a new one in place of one that closed. */
    #takeIdle(): postgres.Sql | undefined {
        const sql = this.#idle.pop();

        return sql === undefined || this.#connections.has(sql) ? sql : this.#replace(sql);
    }

    /** Wait for a released connection, failing once none comes within the pool's wait. */
    async #waitReleased(
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<postgres.Sql> {
        // queue the wait, keeping the world's time while other worlds' work has connections
        const { clock, scheduler } = environment;
        const released = Promise.withResolvers<postgres.Sql>();
        const ended = Promise.withResolvers<void>();
        const pool = { "db.client.connection.pool.name": this.#pool };
        this.#waiters.push(released.resolve);
        this.#pending.add(1, pool);
        if ([...this.#holders.values()].some((holder) => holder !== scheduler)) {
            scheduler.waitUntil(ended.promise).catch(reportError);
        }
        try {
            // race the release against the wait on the clock
            const stop = new AbortController();
            const sql = await Promise.race([
                released.promise,
                clock.sleep(this.#wait, stop.signal).then(
                    () => undefined,
                    (error: unknown) => {
                        if (!stop.signal.aborted) {
                            throw error;
                        }

                        return undefined;
                    },
                ),
            ]).finally(() => stop.abort());

            // take a connection released before or as the wait ended, else refuse the wait
            const isQueued = this.#waiters.includes(released.resolve);
            if (sql !== undefined || !isQueued) {
                return sql ?? (await released.promise);
            }
            this.#timeouts.add(1, pool);
            throw DatabaseError.of(
                "CONNECTION_UNAVAILABLE",
                `connection is unavailable: every one stayed in a transaction for ${this.#wait} ms`,
            );
        } catch (error) {
            // leave the queue, handing on a connection a release gave the wait meanwhile
            const index = this.#waiters.indexOf(released.resolve);
            if (index === -1) {
                this.#handOn(await released.promise);
            } else {
                this.#waiters.splice(index, 1);
            }
            throw error;
        } finally {
            this.#pending.add(-1, pool);
            ended.resolve();
        }
    }

    /** Give a free connection to the oldest waiting reservation, else to the idle ones. */
    #handOn(sql: postgres.Sql): void {
        // give it to the oldest waiting reservation
        const waiter = this.#waiters.shift();
        if (waiter !== undefined) {
            waiter(sql);
        }
        // keep it for the next one
        else {
            this.#idle.push(sql);
        }
    }
}

/** Validate and double-quote a PostgreSQL database identifier. */
function quoteDatabaseIdentifier(name: string): string {
    if (name.length === 0 || name.length > 63 || name.includes("\0")) {
        throw new RangeError(`database identifier is invalid: '${name}'`);
    }

    return `"${name.replaceAll('"', '""')}"`;
}

/** Name a pool by its server's host, port and database, leaving out its credentials. */
function poolName(address: string): string {
    const url = new URL(address);

    return `${url.host}${url.pathname}`;
}

/** Make the reporter of a server's warnings on a telemetry, dropping informational notices. */
export function reportNotices(
    telemetry: Environment["telemetry"],
): (notice: postgres.Notice) => void {
    const { log } = TelemetryScope.of(import.meta.destack.package, telemetry);

    return (notice) => {
        if (notice["severity"] === "WARNING") {
            log.warn("destack.postgres.warned", {
                "db.response.status_code": String(notice["code"]),
                "destack.postgres.message": String(notice["message"]),
            });
        }
    };
}
