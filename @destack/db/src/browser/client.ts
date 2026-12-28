import type { DatabaseEnvironment } from "../database/connection.ts";
import type { DriverValue } from "../table/column.ts";
import init, {
    type Database,
    type PreparedStatement,
    type SqlValue,
} from "@sqlite.org/sqlite-wasm";
import {
    SQLITE_LIMITS,
    SqliteStatementCache,
    SqliteSavepoint,
    SqliteWorkQueue,
    MEMORY_POOL,
    type SqliteImageClient,
    type SqliteLocking,
    type SqliteQueryClient,
    type SqliteTurn,
} from "../sqlite/client.ts";
import { BufferedVfs } from "./vfs.ts";
import { present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";

/** The most log pages before a commit checkpoints itself, 4 MB, which a reopen replays in 0.3 s. */
const WAL_PAGES = 1000;

/** Write-ahead pragmas of WASM SQLite files, the only copy of a person's unsent writes. */
const WAL_PRAGMAS = `PRAGMA foreign_keys = ON; PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = ${WAL_PAGES};`;

/** How long the queue rests before the log moves into the file, past gaps between keystrokes. */
const CHECKPOINT_REST_MILLISECONDS = 250;

/** The prefix of SQLite's warning for a failed step. */
const STEP_WARNING = "sqlite3_step() rc=";

/** The runtime's pool of access handles to files of the origin's private file system. */
type WasmPool = Awaited<ReturnType<Awaited<ReturnType<typeof init>>["installOpfsSAHPoolVfs"]>>;

/** An environment with the locks the origin's pages and workers share. */
interface LockEnvironment {
    /** The locks, as the Web LockManager API has them. */
    readonly locks: {
        /** Take a named lock while a callback runs. */
        readonly request: (
            name: string,
            options: Readonly<Record<string, never>>,
            callback: () => Promise<void>,
        ) => Promise<void>;
    };
}

/** One prepared WASM SQLite statement with its cached column names for object reads. */
interface WasmStatement {
    /** The underlying SQLite WASM prepared statement. */
    readonly statement: PreparedStatement;
    /** Cached column names, populated once on first `all()` read. */
    columnNames: readonly string[] | undefined;
}

/** Statements over one SQLite WebAssembly database, prepared once per text. */
export class WasmQuery implements SqliteQueryClient {
    /** The most values one statement binds, as SQLite binds by default. */
    readonly limits = SQLITE_LIMITS;
    /** Browser WebAssembly SQLite has a single exclusive connection. */
    readonly isExclusive = true;
    /** The database. */
    readonly database: Database;
    /** The prepared statements. */
    readonly statements: SqliteStatementCache<WasmStatement>;
    /** The work queue and the environment each turn waits in, absent within a transaction. */
    readonly queue:
        | { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment }
        | undefined;

    /** Create the client. */
    constructor(
        database: Database,
        statements: SqliteStatementCache<WasmStatement>,
        queue?: { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment },
    ) {
        this.database = database;
        this.statements = statements;
        this.queue = queue;
    }

    /** Read every row as an array of values. */
    values(sql: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        return this.#scheduleSync(() => this.#values(sql, parameters));
    }

    /** Read every row by column name. */
    all(sql: string, parameters: readonly DriverValue[]): Promise<unknown[]> {
        return this.#scheduleSync(() => this.#all(sql, parameters));
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    run(sql: string, parameters: readonly DriverValue[]): Promise<number> {
        return this.#scheduleSync(() => {
            this.#execute(sql, parameters);

            return this.database.changes();
        });
    }

    /** Run a script. */
    exec(script: string): Promise<void> {
        return this.#scheduleSync(() => {
            this.database.exec(script);
        });
    }

    /** Run work in a savepoint at a depth. */
    nest<Value>(
        depth: number,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        return SqliteSavepoint.run(this, depth, operation);
    }

    /** Step a statement and collect each row as a value array. */
    #values(sql: string, parameters: readonly DriverValue[]): unknown[][] {
        return this.statements.run(sql, ({ statement }) => {
            const bind = bindings(parameters);
            try {
                if (bind !== undefined) {
                    statement.bind(bind);
                }
                const rows: unknown[][] = [];
                while (statement.step()) {
                    rows.push(statement.get([]));
                }

                return rows;
            } finally {
                statement.reset(true);
            }
        });
    }

    /** Step a statement and collect each row as an object using cached column names. */
    #all(sql: string, parameters: readonly DriverValue[]): Record<string, unknown>[] {
        return this.statements.run(sql, (cached) => {
            const { statement } = cached;
            const bind = bindings(parameters);
            try {
                if (bind !== undefined) {
                    statement.bind(bind);
                }
                const names = (cached.columnNames ??= statement.getColumnNames());
                const width = names.length;
                const rows: Record<string, unknown>[] = [];
                while (statement.step()) {
                    const values = statement.get([]);
                    const row: Record<string, unknown> = {};
                    for (let index = 0; index < width; index++) {
                        const name = names[index];
                        if (name !== undefined) {
                            row[name] = values[index];
                        }
                    }
                    rows.push(row);
                }

                return rows;
            } finally {
                statement.reset(true);
            }
        });
    }

    /** Step a write statement to completion without allocating row objects. */
    #execute(sql: string, parameters: readonly DriverValue[]): void {
        this.statements.run(sql, ({ statement }) => {
            const bind = bindings(parameters);
            try {
                if (bind !== undefined) {
                    statement.bind(bind);
                }
                while (statement.step()) {
                    // drain any returned rows
                }
            } finally {
                statement.reset(true);
            }
        });
    }

    /** Run synchronous work directly when in a turn or transaction, else queued on the client. */
    #scheduleSync<Value>(work: () => Value): Promise<Value> {
        const execute = (): Promise<Value> => {
            try {
                return Promise.resolve(work());
            } catch (error) {
                return Promise.reject(error);
            }
        };

        return this.queue === undefined
            ? execute()
            : this.queue.work.run(execute, this.queue.environment);
    }
}

/** A connection client over one SQLite WebAssembly database, one transaction at a time. */
export class WasmClient extends WasmQuery implements SqliteImageClient {
    /** The realm's SQLite runtime, compiled and instantiated once, as a realm loads a library. */
    static #runtime: ReturnType<typeof init> | undefined;
    /** The realm's installed OPFS SyncAccessHandle pools, keyed by pool name. */
    static readonly #pools = new Map<string, Promise<WasmPool>>();

    /** The work queue. */
    readonly #queue: SqliteWorkQueue;
    /** The environment the client's turns wait in. */
    readonly #environment: DatabaseEnvironment;
    /** The timer checkpointing once commits rest, absent while none waits. */
    #checkpoint: number | undefined;
    /** The reusable turn handle for this client. */
    #turn: WasmTurn | undefined;

    /** Create the client, its turns waited for in an environment. */
    constructor(database: Database, environment: DatabaseEnvironment) {
        // queue the database's work, each turn waited for in the client's environment
        const queue = new SqliteWorkQueue(environment.telemetry, MEMORY_POOL);
        const statements = new SqliteStatementCache<WasmStatement>(
            environment,
            (sql) => ({ statement: database.prepare(sql), columnNames: undefined }),
            ({ statement }) => statement.finalize(),
        );
        super(database, statements, {
            work: queue,
            environment,
        });
        this.#queue = queue;
        this.#environment = environment;
        this.#checkpoint = undefined;
    }

    /** Open an in-memory database. */
    static async memory(environment: DatabaseEnvironment): Promise<WasmClient> {
        // open with foreign keys enforced
        const sqlite = await WasmClient.#sqlite(environment);
        const database = new sqlite.oo1.DB(":memory:");
        database.exec("PRAGMA foreign_keys = ON;");

        return new WasmClient(database, environment);
    }

    /** Open a named file through the buffered VFS with the same write-ahead pragmas as OPFS. */
    static async file(name: string, environment: DatabaseEnvironment): Promise<WasmClient> {
        // load the runtime and open the file through the buffered VFS over unix
        const sqlite = await WasmClient.#sqlite(environment);
        const buffered = new BufferedVfs(sqlite, "unix", environment.telemetry);
        const database = new sqlite.oo1.DB({ filename: `/${name}`, vfs: buffered.name });
        database.exec(WAL_PRAGMAS);

        return new WasmClient(database, environment);
    }

    /** Preload the realm's SQLite WASM runtime before opening a database file. */
    static preload(environment: DatabaseEnvironment): void {
        WasmClient.#sqlite(environment).catch(() => undefined);
    }

    /** Open a file of the origin's private file system, which one worker holds at a time. */
    static async opfs(
        name: string,
        environment: DatabaseEnvironment & LockEnvironment,
        poolName?: string,
    ): Promise<WasmClient> {
        // load the runtime, then take or reuse the pool of access handles, each step in its span
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        const sqlite = await scope.span("destack.database.runtime", {}, () =>
            WasmClient.#sqlite(environment),
        );
        const key = poolName ?? `destack-${name}`;
        const pool = await scope.span("destack.database.pool", {}, () => {
            let opened = WasmClient.#pools.get(key);
            if (opened === undefined) {
                opened = WasmClient.#pool(sqlite, key, environment).catch((error: unknown) => {
                    if (WasmClient.#pools.get(key) === opened) {
                        WasmClient.#pools.delete(key);
                    }
                    throw error;
                });
                WasmClient.#pools.set(key, opened);
            }

            return opened;
        });

        // open the file in its span
        return scope.span("destack.database.file", {}, async () => {
            // open the file through the pool, buffering each commit's writes
            const buffered = new BufferedVfs(sqlite, pool.vfsName, environment.telemetry);
            const database = new sqlite.oo1.DB({ filename: `/${name}`, vfs: buffered.name });

            // write ahead without shared memory, syncing at checkpoint
            database.exec(WAL_PRAGMAS);

            return new WasmClient(database, environment);
        });
    }

    /** Install a pool of access handles, locking it until the realm ends. */
    static #pool(
        sqlite: Awaited<ReturnType<typeof init>>,
        name: string,
        { locks }: LockEnvironment,
    ): Promise<WasmPool> {
        // wait for the last realm's handles to close
        const installed = Promise.withResolvers<WasmPool>();
        locks
            .request(`destack:${name}:pool`, {}, async () => {
                const pool = await sqlite.installOpfsSAHPoolVfs({ name, initialCapacity: 4 });
                installed.resolve(pool);
                await new Promise<never>(() => {});
            })
            .catch(installed.reject);

        return installed.promise;
    }

    /** Read the realm's SQLite runtime, loading it at the first database. */
    static #sqlite(environment: DatabaseEnvironment): ReturnType<typeof init> {
        WasmClient.#runtime ??= environment.scheduler
            .run(async () => {
                // load the runtime without its failed step warning
                const sqlite = await init();
                const { warn } = sqlite.config;
                sqlite.config.warn = (...parts: unknown[]) => {
                    if (parts[0] !== STEP_WARNING) {
                        warn(...parts);
                    }
                };

                return sqlite;
            })
            .catch((error: unknown) => {
                // load the runtime again after a failed load
                WasmClient.#runtime = undefined;
                throw error;
            });

        return WasmClient.#runtime;
    }

    /** Close the database after its work, which checkpoints and truncates its WAL. */
    async close(): Promise<void> {
        this.#environment.clock.clearTimeout(this.#checkpoint);
        this.#checkpoint = undefined;
        await this.#queue.run(async () => {
            this.statements.close();
            if (this.database.isOpen()) {
                this.database.exec("PRAGMA wal_checkpoint(TRUNCATE);");
                this.database.close();
            }
        }, this.#environment);
    }

    /** Open an empty database in memory. */
    empty(environment: DatabaseEnvironment): Promise<WasmClient> {
        return WasmClient.memory(environment);
    }

    /** Read the database as one image, after its earlier work. */
    async serialize(): Promise<Uint8Array> {
        const sqlite = await WasmClient.#sqlite(this.#environment);

        return await this.#queue.run(async () => {
            const pointer = present(this.database.pointer, "the database's pointer");

            return sqlite.capi.sqlite3_js_db_export(pointer);
        }, this.#environment);
    }

    /** Replace the database with an image, after its earlier work. */
    async deserialize(image: Uint8Array): Promise<void> {
        const sqlite = await WasmClient.#sqlite(this.#environment);
        await this.#queue.run(async () => {
            // finalize the statements prepared over the replaced database
            this.statements.close();

            // hand SQLite a copy it frees and grows itself
            const { capi } = sqlite;
            const pointer = present(this.database.pointer, "the database's pointer");
            const copied = sqlite.wasm.allocFromTypedArray(image);
            const flags = capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE;
            const length = image.byteLength;
            const code = capi.sqlite3_deserialize(pointer, "main", copied, length, length, flags);

            // fail loudly on a refused image
            if (code !== capi.SQLITE_OK) {
                throw new TypeError(`cannot deserialize the database: SQLite answered ${code}`);
            }
        }, this.#environment);
    }

    /** Run work in the database's turn, with the connection to itself. */
    turn<Value>(work: (turn: SqliteTurn) => Promise<Value>): Promise<Value> {
        const turn = (this.#turn ??= new WasmTurn(this));

        return this.#queue.run(() => work(turn), this.#environment);
    }

    /** Move the write-ahead log into the file once the queue rests, or at `WAL_PAGES` by SQLite. */
    checkpointAtRest(): void {
        this.#checkpoint ??= this.#environment.clock.setTimeout(
            () => this.#checkpointRested(),
            CHECKPOINT_REST_MILLISECONDS,
        );
    }

    /** Move the write-ahead log into the file, else wait for the rest of the queue's rest. */
    #checkpointRested(): void {
        // wait again while work runs, else from the latest work
        const { clock } = this.#environment;
        const rested = this.#queue.rest(clock.now());
        if (rested < CHECKPOINT_REST_MILLISECONDS) {
            this.#checkpoint = clock.setTimeout(
                () => this.#checkpointRested(),
                CHECKPOINT_REST_MILLISECONDS - rested,
            );
        }
        // empty the log in its own turn, as a closed tab leaves it to the next open
        else {
            this.#checkpoint = undefined;
            const checkpoint = async () => {
                this.database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            };
            this.#queue
                .run(checkpoint, this.#environment)
                .catch((error: unknown) => globalThis.reportError(error));
        }
    }
}

/** A SQLite WebAssembly database in its turn, whose statements and transactions run at once. */
export class WasmTurn extends WasmQuery implements SqliteTurn {
    /** The client whose turn this is, which checkpoints after commits. */
    readonly client: WasmClient;

    /** Run statements on a client's database in its turn. */
    constructor(client: WasmClient) {
        super(client.database, client.statements);
        this.client = client;
    }

    /** Run work in a transaction, committing once it settles and rolling back when it fails. */
    async transact<Value>(
        locking: SqliteLocking,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        // commit or roll back by the work's outcome, reusing prepared transaction statements
        this.#step(`BEGIN ${locking.toUpperCase()}`);
        try {
            const value = await operation(this);
            this.#step("COMMIT");
            this.client.checkpointAtRest();

            return value;
        } catch (error) {
            this.#step("ROLLBACK");
            throw error;
        }
    }

    /** Step one parameterless SQL statement through the prepared statement cache. */
    #step(sql: string): void {
        this.statements.run(sql, ({ statement }) => {
            try {
                while (statement.step()) {
                    // drain any returned rows
                }
            } finally {
                statement.reset(true);
            }
        });
    }
}

/** Read parameters as bindings, booleans as SQLite integers, none when empty. */
function bindings(parameters: readonly DriverValue[]): SqlValue[] | undefined {
    return parameters.length === 0
        ? undefined
        : parameters.map((value) => (typeof value === "boolean" ? Number(value) : value));
}
