import type { DatabaseEnvironment } from "./connection.ts";
import type { Scheduler, WaitOptions } from "@destack/environment";
import type postgres from "postgres";
import type { Dialect } from "../dialect/dialect.ts";
import { literal, quote } from "../dialect/quote.ts";
import { DatabaseError, isDisconnected } from "../error/error.ts";
import type { PostgresPool } from "../postgres/pool.ts";
import type { DriverValue } from "../table/column.ts";
import type { SqliteConnectionClient, SqliteQueryClient, SqliteTurn } from "../sqlite/client.ts";
import { TRANSACTION_SETTING } from "../log/schema.ts";

/** PostgreSQL's limits: 65,533 values, the most Postgres.js binds, and 1,664 target columns. */
const POSTGRES_LIMITS: SqlLimits = { variables: 65_533, columns: 1_664 };

/** The wait of a PostgreSQL statement, which may wait on the world's later work through a lock. */
const UNORDERED: WaitOptions = { isOrdered: false };

/** The limits an engine sets on one statement, as SQLite's sqlite3_limit categories name them. */
export interface SqlLimits {
    /** The most values one statement binds, SQLITE_LIMIT_VARIABLE_NUMBER. */
    readonly variables: number;
    /** The most columns one select returns, SQLITE_LIMIT_COLUMN. */
    readonly columns: number;
}

/** How a transaction isolates its reads and whether it writes. */
export interface SessionTransaction {
    /** Whether the transaction only reads. */
    readonly isReadOnly: boolean;
    /** The PostgreSQL isolation level. */
    readonly isolationLevel: "read committed" | "repeatable read" | "serializable";
}

/** Statements over one SQLite or PostgreSQL connection, or one of its transactions. */
export interface Session {
    /** The SQL dialect. */
    readonly dialect: Dialect;
    /** The limits the engine sets on one statement. */
    readonly limits: SqlLimits;
    /** Whether no other connection can write to this SQLite database. */
    readonly isExclusive?: boolean;
    /** Read every row as an array of values, integers exact. */
    readonly values: (text: string, parameters: readonly DriverValue[]) => Promise<unknown[][]>;
    /** Read every row by column name. */
    readonly all: (
        text: string,
        parameters: readonly DriverValue[],
    ) => Promise<Record<string, unknown>[]>;
    /** Run a statement for its effect, answering how many rows it changed. */
    readonly run: (text: string, parameters: readonly DriverValue[]) => Promise<number>;
    /** Run a script of statements in one round trip. */
    readonly exec: (script: string) => Promise<void>;
    /** Commit work in a transaction, or in a savepoint within one, rolling back when it fails. */
    readonly transaction: <Value>(
        operation: (session: Session) => Promise<Value>,
        options: SessionTransaction,
    ) => Promise<Value>;
    /** Run work in the connection's turn, with a session whose statements run at once. */
    readonly turn: <Value>(work: (session: Session) => Promise<Value>) => Promise<Value>;
}

/** Statements over a SQLite connection client, or one of its transactions at a savepoint depth. */
export class SqliteSession implements Session {
    /** The SQL dialect. */
    readonly dialect = "sqlite";
    /** The limits the client's engine sets on one statement. */
    readonly limits: SqlLimits;
    /** The client running statements. */
    readonly client: SqliteQueryClient;
    /** The connection queuing turns, or the turn starting transactions, absent inside one. */
    readonly #opener: SqliteConnectionClient | SqliteTurn | undefined;
    /** The savepoint depth inside a transaction. */
    readonly #depth: number;
    /** The scheduler counting each transaction's opening and commit in flight. */
    readonly #scheduler: Scheduler;

    /** Run statements on a connection, in its turn, or in a transaction at a depth. */
    constructor(
        client: SqliteConnectionClient | SqliteTurn | SqliteQueryClient,
        scheduler: Scheduler,
        depth?: number,
    ) {
        // keep the engine's statement limits
        this.limits = client.limits;

        // keep the client, the connection or turn outside a transaction, the depth and the scheduler
        this.client = client;
        const isOpener = depth === undefined && ("turn" in client || "transact" in client);
        this.#opener = isOpener ? client : undefined;
        this.#depth = depth ?? 0;
        this.#scheduler = scheduler;
    }

    /** Whether no other connection can write to this SQLite database. */
    get isExclusive(): boolean {
        return this.client.isExclusive === true;
    }

    /** Read every row as an array of values, integers exact. */
    values(text: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        return this.client.values(text, parameters);
    }

    /** Read every row by column name. */
    async all(
        text: string,
        parameters: readonly DriverValue[],
    ): Promise<Record<string, unknown>[]> {
        const rows = await this.client.all(text, parameters);

        return rows.map(requireRecord);
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    async run(text: string, parameters: readonly DriverValue[]): Promise<number> {
        return await this.client.run(text, parameters);
    }

    /** Run a script of statements in one round trip. */
    async exec(script: string): Promise<void> {
        await this.client.exec(script);
    }

    /** Commit work in a transaction, immediate unless read-only, or nest it in a savepoint. */
    transaction<Value>(
        operation: (session: Session) => Promise<Value>,
        options: SessionTransaction,
    ): Promise<Value> {
        // nest inside an open transaction
        const scheduler = this.#scheduler;
        const opener = this.#opener;
        if (opener === undefined) {
            return transact(scheduler, operation, (body) =>
                this.client.nest(this.#depth, (client) =>
                    body(new SqliteSession(client, scheduler, this.#depth + 1)),
                ),
            );
        }
        // start a transaction in the turn
        else if ("transact" in opener) {
            const locking = options.isReadOnly ? "deferred" : "immediate";

            return transact(scheduler, operation, (body) =>
                opener.transact(locking, (client) => body(new SqliteSession(client, scheduler, 0))),
            );
        }
        // take the connection's turn first
        else {
            return this.turn((session) => session.transaction(operation, options));
        }
    }

    /** Cached turn session reused across standalone turns on the same turn client. */
    #turnSession: { readonly turn: SqliteTurn; readonly session: SqliteSession } | undefined;

    /** Run work in the connection's turn, or at once within it or a transaction. */
    turn<Value>(work: (session: Session) => Promise<Value>): Promise<Value> {
        // run immediately inside a turn or transaction, else enter the opener's turn
        const opener = this.#opener;
        const scheduler = this.#scheduler;
        if (opener === undefined || "transact" in opener) {
            return work(this);
        }

        return opener.turn((turn) => {
            // reuse the turn session when the client reuses its turn handle
            let cached = this.#turnSession;
            if (cached?.turn !== turn) {
                cached = { turn, session: new SqliteSession(turn, scheduler) };
                this.#turnSession = cached;
            }

            return work(cached.session);
        });
    }
}

/** Where a PostgreSQL session runs: on a pool, or in a transaction at a savepoint depth. */
export type PostgresConnection =
    | { readonly pool: PostgresPool }
    | { readonly transaction: postgres.Sql; readonly depth: number };

/** Match single DML or query statements PostgreSQL can prepare. */
const PREPARABLE = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/iu;

/** Maximum distinct SQL strings tracked per session before resetting the prepare gate. */
const MAX_PREPARED_SEEN = 1024;

/** Statements over a PostgreSQL pool, or one of its transactions on a reserved connection. */
export class PostgresSession implements Session {
    /** The SQL dialect. */
    readonly dialect = "postgresql";
    /** The limits PostgreSQL sets on one statement. */
    readonly limits = POSTGRES_LIMITS;
    /** The pool, or the transaction's reserved connection and savepoint depth. */
    readonly connection: PostgresConnection;
    /** The schema a script's statements name their relations in. */
    readonly schema: string;
    /** The environment whose scheduler counts each statement, opening and commit in flight. */
    readonly #environment: DatabaseEnvironment;
    /** SQL strings run once in this session, prepared from their second run onward. */
    readonly #seen: Set<string>;
    /** Whether a transaction nested in this one is open, which no sibling may join. */
    #isNesting = false;

    /** Run statements on a pool or in a transaction, in a schema, in an environment. */
    constructor(
        connection: PostgresConnection,
        schema: string,
        environment: DatabaseEnvironment,
        seen: Set<string> = new Set(),
    ) {
        // store the connection, schema, environment and seen statements
        this.connection = connection;
        this.schema = schema;
        this.#environment = environment;
        this.#seen = seen;
    }

    /** Read every row as an array of values, preparing repeated statements per connection. */
    async values(text: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        const prepare = this.#prepare(text);
        const rows = await this.#statement((client) =>
            client.unsafe(text, parameters.map(postgresParameter), { prepare }).values().execute(),
        );

        return [...rows].map(requireArray);
    }

    /** Read every row by column name. */
    async all(
        text: string,
        parameters: readonly DriverValue[],
    ): Promise<Record<string, unknown>[]> {
        const prepare = this.#prepare(text);
        const rows = await this.#statement((client) =>
            client.unsafe(text, parameters.map(postgresParameter), { prepare }).execute(),
        );

        return [...rows].map(requireRecord);
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    async run(text: string, parameters: readonly DriverValue[]): Promise<number> {
        const prepare = this.#prepare(text);
        const result = await this.#statement((client) =>
            client.unsafe(text, parameters.map(postgresParameter), { prepare }).execute(),
        );

        return result.count;
    }

    /** Prepare repeated statements so one-off queries stay single-round-trip. */
    #prepare(text: string): boolean {
        if (text.length > 8_192 || !PREPARABLE.test(text) || text.includes(";")) {
            return false;
        }
        if (this.#seen.has(text)) {
            return true;
        }
        if (this.#seen.size >= MAX_PREPARED_SEEN) {
            this.#seen.clear();
        }
        this.#seen.add(text);

        return false;
    }

    /** Run a script as one simple query in the schema, one implicit transaction outside one. */
    async exec(script: string): Promise<void> {
        // name the schema for the script's own transaction, as its statements and functions name none
        const placed = `SELECT set_config('search_path', ${literal(quote(this.schema))}, true); ${script}`;
        await this.#statement((client) => client.unsafe(placed).simple().execute());
    }

    /** Commit work in a transaction on a reserved connection, or nest it in a savepoint. */
    async transaction<Value>(
        operation: (session: Session) => Promise<Value>,
        options: SessionTransaction,
    ): Promise<Value> {
        // reserve a connection, then begin on it
        const { connection, schema } = this;
        const environment = this.#environment;
        const { scheduler } = environment;
        if ("pool" in connection) {
            const { pool } = connection;
            const open = options.isReadOnly
                ? `BEGIN ISOLATION LEVEL ${options.isolationLevel} READ ONLY`
                : `BEGIN ISOLATION LEVEL ${options.isolationLevel} READ WRITE; SET LOCAL ${TRANSACTION_SETTING} = '1'`;
            const transaction = await pool.reserve(environment);
            try {
                return await transact(scheduler, operation, (body) =>
                    block(
                        transaction,
                        { open, commit: "COMMIT", rollback: "ROLLBACK" },
                        () =>
                            body(
                                new PostgresSession(
                                    { transaction, depth: 0 },
                                    schema,
                                    environment,
                                    this.#seen,
                                ),
                            ),
                        scheduler,
                    ),
                );
            } finally {
                pool.release(transaction);
            }
        }

        // refuse a second nested transaction, whose statements would mix with its sibling's
        if (this.#isNesting) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                "nested transaction is invalid: began while its sibling is open, so run them in turn",
            );
        }

        // nest at the depth's savepoint, alone until it ends
        const { transaction, depth } = connection;
        const savepoint = quote(`savepoint_${depth}`);
        this.#isNesting = true;

        return await transact(scheduler, operation, (body) =>
            block(
                transaction,
                {
                    open: `SAVEPOINT ${savepoint}`,
                    commit: `RELEASE SAVEPOINT ${savepoint}`,
                    rollback: `ROLLBACK TO SAVEPOINT ${savepoint}`,
                },
                () =>
                    body(
                        new PostgresSession(
                            { transaction, depth: depth + 1 },
                            schema,
                            environment,
                            this.#seen,
                        ),
                    ),
                scheduler,
            ),
        ).finally(() => {
            this.#isNesting = false;
        });
    }

    /** Run work at once, as each statement takes a pooled connection itself. */
    turn<Value>(work: (session: Session) => Promise<Value>): Promise<Value> {
        return work(this);
    }

    /** Run one statement, in the open transaction or on its own in one round trip. */
    async #statement<Result>(run: (client: postgres.Sql) => Promise<Result>): Promise<Result> {
        // run it in the open transaction, nested ones included, as the log identity stamps there
        const { connection } = this;
        if (!("pool" in connection)) {
            return await this.#environment.scheduler.waitUntil(
                run(connection.transaction),
                UNORDERED,
            );
        }

        // send the statement on a reserved connection, as it names its schema itself
        const { pool } = connection;
        const environment = this.#environment;
        const sql = await pool.reserve(environment);
        try {
            return await environment.scheduler.waitUntil(run(sql), UNORDERED);
        } finally {
            pool.release(sql);
        }
    }
}

/** Run a body between the statements opening and committing a block, rolling back on failure. */
async function block<Value>(
    client: postgres.Sql,
    statements: { readonly open: string; readonly commit: string; readonly rollback: string },
    body: () => Promise<Value>,
    scheduler: Scheduler,
): Promise<Value> {
    // send the opening before the body's statements, each statement a peer
    const send = (statement: string) =>
        scheduler.waitUntil(client.unsafe(statement).simple().execute(), UNORDERED);
    const settled = await Promise.allSettled([send(statements.open), body()]);

    // commit a block whose opening and body succeeded, refusing a commit the server rolled back
    const [opened, ran] = settled;
    if (opened.status === "fulfilled" && ran.status === "fulfilled") {
        const committed = await send(statements.commit);
        if (committed.command === "ROLLBACK") {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                "the transaction rolled back at its commit, after a statement in it failed",
            );
        }

        return ran.value;
    }

    // roll back a failed block, then fail with its first failure
    const failure = firstFailure(settled);
    try {
        await send(statements.rollback);
    } catch (cleanup) {
        // leave the rollback to the server where the connection closed
        if (isDisconnected(cleanup)) {
            throw failure;
        }
        throw new AggregateError([failure, cleanup], "transaction and rollback failed", {
            cause: cleanup,
        });
    }
    throw failure;
}

/** Read the first failure of settled work that failed, refusing work that did not. */
function firstFailure(settled: readonly PromiseSettledResult<unknown>[]): unknown {
    for (const each of settled) {
        if (each.status === "rejected") {
            const reason: unknown = each.reason;

            return reason;
        }
    }

    throw new TypeError("the settled work has no failure");
}

/** Run a transaction's body, counting its opening and its end in flight on a scheduler. */
async function transact<Value>(
    scheduler: Scheduler,
    operation: (session: Session) => Promise<Value>,
    open: (body: (session: Session) => Promise<Value>) => Promise<Value>,
): Promise<Value> {
    // count the opening until the body starts, and the commit or rollback once it ends
    const opening = Promise.withResolvers<void>();
    const ending = Promise.withResolvers<void>();
    scheduler.task(() => opening.promise).catch(reportError);
    try {
        return await open(async (session) => {
            opening.resolve();
            try {
                return await operation(session);
            } finally {
                scheduler.task(() => ending.promise).catch(reportError);
            }
        });
    } finally {
        opening.resolve();
        ending.resolve();
    }
}

/** Require a driver row to be an array of values. */
function requireArray(row: unknown): unknown[] {
    if (!Array.isArray(row)) {
        throw new TypeError("the database driver returned a record instead of an array of values");
    }

    return row;
}

/** Require a driver row to be a record of values by column name. */
function requireRecord(row: unknown): Record<string, unknown> {
    if (!isRecord(row)) {
        throw new TypeError("the database driver returned an array of values instead of a record");
    }

    return row;
}

/** Report whether a driver row is a record. */
function isRecord(row: unknown): row is Record<string, unknown> {
    return typeof row === "object" && row !== null && !Array.isArray(row);
}

/** Pass a value to PostgreSQL, a 64-bit integer as decimal text for exact int8 columns. */
function postgresParameter(value: DriverValue): postgres.ParameterOrJSON<never> {
    return typeof value === "bigint" ? value.toString() : value;
}
