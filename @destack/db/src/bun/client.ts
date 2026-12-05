import { basename } from "node:path";
import { Clock } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import type { DatabaseEnvironment } from "../database/connection.ts";
/// <reference types="bun" />
import type * as bun from "bun:sqlite";
import type { DriverValue } from "../table/column.ts";
import {
    SQLITE_LIMITS,
    SqliteStatementCache,
    SqliteSavepoint,
    SqliteWorkQueue,
    MEMORY_POOL,
    type SqliteConnectionClient,
    type SqliteLocking,
    type SqliteQueryClient,
    type SqliteTurn,
} from "../sqlite/client.ts";
import { SqliteScript } from "../sqlite/script.ts";
import { present } from "@destack/schema";
import type {} from "@destack/package/import-meta";

/** The work queue of each database file by its real path: one writer per file in the process. */
const FILE_QUEUES = new Map<string, SqliteWorkQueue>();

/** A prepared Bun statement. */
type BunStatement = bun.Statement<unknown, bun.SQLQueryBindings[]>;

/** Statements on one SQLite database, prepared once per text. */
export class BunQuery implements SqliteQueryClient {
    /** The most values one statement binds, as SQLite binds by default. */
    readonly limits = SQLITE_LIMITS;
    /** The database. */
    readonly database: bun.Database;
    /** The prepared statements. */
    readonly statements: SqliteStatementCache<BunStatement>;
    /** The work queue and the environment each turn waits in, absent within a transaction. */
    readonly queue:
        | { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment }
        | undefined;

    /** Create the client. */
    constructor(
        database: bun.Database,
        statements: SqliteStatementCache<BunStatement>,
        queue?: { readonly work: SqliteWorkQueue; readonly environment: DatabaseEnvironment },
    ) {
        this.database = database;
        this.statements = statements;
        this.queue = queue;
    }

    /** Read every row as an array of values, integers exact. */
    values(sql: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        return this.#schedule(async () =>
            this.statements
                .take(sql)
                .safeIntegers(true)
                .values(...parameters),
        );
    }

    /** Read every row by column name. */
    all(sql: string, parameters: readonly DriverValue[]): Promise<unknown[]> {
        return this.#schedule(async () =>
            this.statements
                .take(sql)
                .safeIntegers(false)
                .all(...parameters),
        );
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    async run(sql: string, parameters: readonly DriverValue[]): Promise<number> {
        return await this.#schedule(
            async () => this.statements.take(sql).run(...parameters).changes,
        );
    }

    /** Run a script statement by statement, since Bun reports only a script's last failure. */
    exec(script: string): Promise<void> {
        return this.#schedule(async () => {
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

    /** Run work behind the queue, or at once within a transaction. */
    #schedule<Value>(work: () => Promise<Value>): Promise<Value> {
        return this.queue === undefined
            ? work()
            : this.queue.work.run(work, this.queue.environment);
    }
}

/** A connection client over one SQLite database, one transaction at a time per file and process. */
export class BunClient extends BunQuery implements SqliteConnectionClient {
    /** The work queue of the database file. */
    readonly #queue: SqliteWorkQueue;
    /** The environment the client's turns wait in. */
    readonly #environment: DatabaseEnvironment;

    /** Create the client, its turns waited for in an environment. */
    constructor(database: bun.Database, environment: DatabaseEnvironment) {
        // share the file's queue, each turn waited for in the client's environment
        const queue = BunClient.queue(database, environment);
        super(
            database,
            new SqliteStatementCache(
                environment,
                (sql) => database.prepare<unknown, bun.SQLQueryBindings[]>(sql),
                (statement) => statement.finalize(),
            ),
            {
                work: queue,
                environment,
            },
        );
        this.#queue = queue;
        this.#environment = environment;
    }

    /** Read the work queue of a database's file by its real path, or a separate one in memory. */
    static queue(database: bun.Database, environment: DatabaseEnvironment): SqliteWorkQueue {
        // give each memory database a separate queue
        const file = BunClient.file(database);
        if (file === "") {
            return new SqliteWorkQueue(environment.telemetry, MEMORY_POOL);
        }

        // share one queue per file, however its path was spelled
        const known = FILE_QUEUES.get(file);
        if (known !== undefined) {
            return known;
        }
        const name = file.slice(file.lastIndexOf("/") + 1);
        const queue = new SqliteWorkQueue(environment.telemetry, name);
        FILE_QUEUES.set(file, queue);

        return queue;
    }

    /** Read the real path SQLite resolved for a database's main file, empty in memory. */
    static file(database: bun.Database): string {
        const listed = database
            .query<{ name: string; file: string }, []>("PRAGMA database_list")
            .all();

        return present(
            listed.find((entry) => entry.name === "main"),
            "the database's main file",
        ).file;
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
                // finalize the statements, then close the file, recording the milliseconds each blocked the thread
                const started = Clock.monotonic.now();
                this.statements.close();
                const finalized = Clock.monotonic.now();
                this.database.close();
                span.setAttribute("destack.database.finalize", finalized - started);
                span.setAttribute("destack.database.busy", Clock.monotonic.now() - finalized);
            });
        await this.#queue.run(close, this.#environment);
    }

    /** Run work in the file's turn, with the connection to itself. */
    turn<Value>(work: (turn: SqliteTurn) => Promise<Value>): Promise<Value> {
        return this.#queue.run(
            () => work(new BunTurn(this.database, this.statements)),
            this.#environment,
        );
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
