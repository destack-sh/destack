import { basename, dirname } from "node:path";
import { Clock, type Environment } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type { DatabaseEnvironment } from "../../database/connection.ts";
/// <reference types="bun" />
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import type { DriverValue } from "../../table/column.ts";
import {
    SQLITE_LIMITS,
    SqliteStatementCache,
    SqliteSavepoint,
    SqliteWorkQueue,
    MEMORY_POOL,
    type SqliteFileClient,
    type SqliteImageClient,
    type SqliteLocking,
    type SqliteQueryClient,
    type SqliteTurn,
} from "../client.ts";
import type { SqliteSynchronous } from "../database.ts";
import { SqliteScript } from "../script.ts";
import { present, Uuid } from "@destack/schema";

/**
 * The pragmas that enforce references, in rows and in the schema.
 *
 * Apple's SQLite renames a table despite broken triggers by default, which every other one refuses.
 */
const ENFORCED = "PRAGMA foreign_keys = ON; PRAGMA legacy_alter_table = OFF";

/** The work queue of each open database file by its real path, and its number of clients. */
const FILE_QUEUES = new Map<string, { readonly queue: SqliteWorkQueue; count: number }>();

/** A prepared Bun statement and its active safe-integers mode. */
interface BunStatement {
    /** The prepared statement. */
    readonly statement: Statement<unknown, SQLQueryBindings[]>;
    /** Whether safe integers are currently enabled on the statement. */
    isSafe: boolean;
}

/** Statements on one SQLite database, prepared once per text. */
export class BunQuery implements SqliteQueryClient {
    /** The most values one statement binds, as SQLite binds by default. */
    readonly limits = SQLITE_LIMITS;
    /** The prepared statements. */
    readonly statements: SqliteStatementCache<BunStatement>;
    /** The work queue and the environment each turn waits in, absent within a transaction. */
    readonly queue:
        | { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment }
        | undefined;
    /** The underlying SQLite database handle. */
    #database: Database;

    /** Create the client. */
    constructor(
        database: Database,
        statements: SqliteStatementCache<BunStatement>,
        queue?: { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment },
    ) {
        this.#database = database;
        this.statements = statements;
        this.queue = queue;
    }

    /** Whether no other connection can write to this SQLite database (`:memory:`). */
    get isExclusive(): boolean {
        return this.#database.filename === MEMORY_POOL || this.#database.filename === "";
    }

    /** The database handle. */
    get database(): Database {
        return this.#database;
    }

    /** Replace the underlying database handle after deserializing a template. */
    protected replaceDatabase(database: Database): void {
        this.#database = database;
    }

    /** Read every row as an array of values, integers exact. */
    values(sql: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        return this.#scheduleSync(() =>
            this.statements.run(sql, (cached) => {
                if (!cached.isSafe) {
                    cached.statement.safeIntegers(true);
                    cached.isSafe = true;
                }

                return cached.statement.values(...parameters);
            }),
        );
    }

    /** Read every row by column name. */
    all(sql: string, parameters: readonly DriverValue[]): Promise<unknown[]> {
        return this.#scheduleSync(() =>
            this.statements.run(sql, (cached) => {
                if (cached.isSafe) {
                    cached.statement.safeIntegers(false);
                    cached.isSafe = false;
                }

                return cached.statement.all(...parameters);
            }),
        );
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    run(sql: string, parameters: readonly DriverValue[]): Promise<number> {
        return this.#scheduleSync(() =>
            this.statements.run(sql, (cached) => cached.statement.run(...parameters).changes),
        );
    }

    /** Run a script statement by statement, since Bun reports only a script's last failure. */
    exec(script: string): Promise<void> {
        return this.#scheduleSync(() => {
            for (const statement of SqliteScript.statements(script)) {
                this.database.run(statement);
            }
        });
    }

    /** Run work in a savepoint at a depth. */
    nest<Value>(
        depth: number,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        return SqliteSavepoint.run(this, depth, operation);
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

/** How a file database is opened, which a reopen repeats. */
export interface BunConfiguration {
    /** How the file syncs its commits. */
    readonly synchronous: SqliteSynchronous;
    /** Set the pragmas of an opened file. */
    readonly apply: (database: Database) => void;
}

/** A connection client over one SQLite database, one transaction at a time per file and process. */
export class BunClient extends BunQuery implements SqliteImageClient, SqliteFileClient {
    /** The work queue of the database file. */
    readonly #queue: SqliteWorkQueue;
    /** The real path of the file whose queue it shares, absent in memory and with a queue given. */
    #file: string | undefined;
    /** The environment the client's turns wait in. */
    readonly #environment: DatabaseEnvironment;
    /** The configuration of a file database, absent for memory handles. */
    readonly #configuration: BunConfiguration | undefined;
    /** Whether the current SQLite handle is open. */
    #isOpen = true;
    /** The reusable turn handle for the current SQLite database handle. */
    #turn: BunTurn | undefined;

    /** Create the client, its turns waited for in the file's queue by default. */
    constructor(
        database: Database,
        environment: DatabaseEnvironment,
        configuration?: BunConfiguration,
        queue?: SqliteWorkQueue,
    ) {
        // share the queue of the file, else use the given one
        const file = queue === undefined ? BunClient.file(database) : undefined;
        const work = queue ?? BunClient.#share(file, environment);

        // prepare statements on the database, each turn waited for in the environment
        super(
            database,
            new SqliteStatementCache<BunStatement>(
                environment,
                (sql) => ({
                    statement: this.database.prepare<unknown, SQLQueryBindings[]>(sql),
                    isSafe: false,
                }),
                (cached) => cached.statement.finalize(),
            ),
            {
                work,
                environment,
            },
        );
        this.#queue = work;
        this.#file = file;
        this.#environment = environment;
        this.#configuration = configuration;
    }

    /** Share the work queue of a file, or make one for a database in memory. */
    static #share(file: string | undefined, environment: DatabaseEnvironment): SqliteWorkQueue {
        // give each memory database a separate queue
        if (file === undefined) {
            return new SqliteWorkQueue(environment.telemetry, MEMORY_POOL);
        }

        // count another client of an open file
        const known = FILE_QUEUES.get(file);
        if (known !== undefined) {
            known.count += 1;

            return known.queue;
        }

        // open the file's queue
        const name = file.slice(file.lastIndexOf("/") + 1);
        const queue = new SqliteWorkQueue(environment.telemetry, name);
        FILE_QUEUES.set(file, { queue, count: 1 });

        return queue;
    }

    /** Read the real path SQLite resolved for a database's main file, absent in memory. */
    static file(database: Database): string | undefined {
        const listed = database
            .query<{ name: string; file: string }, []>("PRAGMA database_list")
            .all();
        const { file } = present(
            listed.find((entry) => entry.name === "main"),
            "the database's main file",
        );

        return file === "" ? undefined : file;
    }

    /** Open an empty database in memory, enforcing foreign keys. */
    empty(environment: DatabaseEnvironment): Promise<BunClient> {
        const database = new Database(":memory:");
        database.run(ENFORCED);

        return Promise.resolve(new BunClient(database, environment));
    }

    /** Open the file read only, its work queued apart, or none for a database in memory. */
    reader(): BunClient | undefined {
        // leave a database that no other connection reaches
        const file = BunClient.file(this.database);
        if (file === undefined) {
            return undefined;
        }

        // open the file with its configuration, whose pragmas write nothing
        const database = new Database(file, { readonly: true });
        try {
            this.#configuration?.apply(database);
        } catch (error) {
            database.close();
            throw error;
        }
        const queue = new SqliteWorkQueue(this.#environment.telemetry, basename(file));

        return new BunClient(database, this.#environment, this.#configuration, queue);
    }

    /** Read the database as one image, after its earlier work. */
    serialize(): Promise<Uint8Array> {
        return this.#queue.run(() => Promise.resolve(this.database.serialize()), this.#environment);
    }

    /** Replace the database with an image, after its earlier work. */
    async deserialize(image: Uint8Array): Promise<void> {
        await this.#queue.run(async () => {
            // finalize the statements prepared over the replaced database
            this.statements.close();
            const file = BunClient.file(this.database);

            // replace an in-memory database directly
            if (file === undefined) {
                const replacement = Database.deserialize(image);
                try {
                    replacement.run(ENFORCED);
                } catch (error) {
                    replacement.close();
                    throw error;
                }
                this.database.close();
                this.replaceDatabase(replacement);
                this.#turn = undefined;
                this.#isOpen = true;
            }
            // replace a file database atomically via a temporary file, then reopen and configure it
            else {
                const files = hasFiles(this.#environment) ? this.#environment.files : undefined;
                if (files === undefined) {
                    throw new TypeError(
                        `cannot deserialize file database '${file}': environment lacks files`,
                    );
                }
                const temporary = `${file}.template-${Uuid.v4(this.#environment.random)}`;
                const isSynced = this.#configuration?.synchronous === "full";
                await files.writeFile(temporary, image);
                try {
                    // write the image to the device before it takes the file's place
                    if (isSynced) {
                        await files.sync(temporary, "device");
                    }

                    // close the empty handle, clear its WAL files and move the template into place
                    this.database.close();
                    this.#isOpen = false;
                    for (const suffix of ["-wal", "-shm"]) {
                        await files.remove(`${file}${suffix}`, { force: true });
                    }
                    await files.rename(temporary, file);
                    if (isSynced) {
                        await files.sync(dirname(file), "device");
                    }
                } catch (error) {
                    await files.remove(temporary, { force: true });
                    throw error;
                }
                const replacement = new Database(file);
                try {
                    if (this.#configuration !== undefined) {
                        this.#configuration.apply(replacement);
                    } else {
                        replacement.run(ENFORCED);
                    }
                } catch (error) {
                    replacement.close();
                    throw error;
                }
                this.replaceDatabase(replacement);
                this.#turn = undefined;
                this.#isOpen = true;
            }
        }, this.#environment);
    }

    /** Close the database after its work. */
    async close(): Promise<void> {
        // trace the close in a span by the file's name, in the file's queue
        const scope = TelemetryScope.of(import.meta.destack.package, this.#environment.telemetry);
        const { filename } = this.database;
        const attributes = {
            "db.namespace": filename === ":memory:" ? "memory" : basename(filename),
        };
        const close = () =>
            scope.span("destack.database.close", attributes, async (span) => {
                // finalize the statements, then close the file if still open
                const started = Clock.monotonic.now();
                this.statements.close();
                const finalized = Clock.monotonic.now();
                if (this.#isOpen) {
                    this.database.close();
                    this.#isOpen = false;
                }
                span.setAttribute("destack.database.finalize", finalized - started);
                span.setAttribute("destack.database.busy", Clock.monotonic.now() - finalized);
            });
        try {
            await this.#queue.run(close, this.#environment);
        } finally {
            // remove the file's queue with its last client
            if (this.#file !== undefined) {
                const entry = present(FILE_QUEUES.get(this.#file), "the file's work queue");
                entry.count -= 1;
                if (entry.count === 0) {
                    FILE_QUEUES.delete(this.#file);
                }
                this.#file = undefined;
            }
        }
    }

    /** Run work in the file's turn, with the connection to itself. */
    turn<Value>(work: (turn: SqliteTurn) => Promise<Value>): Promise<Value> {
        const turn = (this.#turn ??= new BunTurn(this.database, this.statements));

        return this.#queue.run(() => work(turn), this.#environment);
    }
}

/** A Bun SQLite connection in its file's turn, whose statements and transactions run at once. */
export class BunTurn extends BunQuery implements SqliteTurn {
    /** Run work in a transaction, committing once it settles and rolling back when it fails. */
    async transact<Value>(
        locking: SqliteLocking,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        // commit or roll back by the work's outcome
        this.database.run(`BEGIN ${locking.toUpperCase()}`);
        try {
            const value = await operation(this);
            this.#commit();

            return value;
        } catch (error) {
            this.database.run("ROLLBACK");
            throw error;
        }
    }

    /** Commit the transaction, adding the failing row to a foreign key error. */
    #commit(): void {
        try {
            this.database.run("COMMIT");
        } catch (error) {
            // read the first row with a missing parent
            const failing = this.database
                .query<{ table: string; rowid: number; parent: string }, []>(
                    "PRAGMA foreign_key_check",
                )
                .get();

            // pass any other failure on
            if (failing === null) {
                throw error;
            }
            const { table, rowid, parent } = failing;

            throw new Error(
                `FOREIGN KEY constraint failed: '${table}' row '${rowid}' lacks its '${parent}'`,
                { cause: error },
            );
        }
    }
}

/** Report whether an environment has files, as replacing a file database needs. */
function hasFiles(
    environment: DatabaseEnvironment,
): environment is DatabaseEnvironment & Environment<"files"> {
    return "files" in environment;
}
