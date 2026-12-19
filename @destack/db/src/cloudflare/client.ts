import type { DriverValue } from "../table/column.ts";
import type {
    SqliteConnectionClient,
    SqliteLocking,
    SqliteQueryClient,
    SqliteTurn,
} from "../sqlite/client.ts";
import type { SqlLimits } from "../database/session.ts";
import { SqliteScript } from "../sqlite/script.ts";
import type { DurableObjectDatabaseHost, StorageTransaction } from "./host.ts";

/** The rows one statement of a Durable Object's SQL storage yields. */
export interface DurableObjectCursor {
    /** Read every row as a named object. */
    readonly toArray: () => Record<string, unknown>[];
    /** Read every row as an array of values. */
    readonly raw: () => Iterable<unknown[]>;
    /** The rows the statement read so far, all of them once its rows are read. */
    readonly rowsRead: number;
    /** The rows the statement wrote. */
    readonly rowsWritten: number;
}

/** The Durable Object storage APIs the client uses. */
export interface DurableObjectStorage {
    /** The object's SQLite database. */
    readonly sql: {
        /** Execute one statement with bound parameters. */
        readonly exec: (query: string, ...bindings: unknown[]) => DurableObjectCursor;
        /** The bytes the object's SQLite database takes. */
        readonly databaseSize: number;
    };
    /** Run work in a transaction, nested in the current one when inside it. */
    readonly transaction: <Value>(closure: () => Promise<Value>) => Promise<Value>;
    /** Delete everything the object stores. */
    readonly deleteAll: () => Promise<void>;
}

/** Durable Object SQLite's limits, as measured: 100 bound values, 100 result columns. */
export const DURABLE_OBJECT_LIMITS: SqlLimits = { variables: 100, columns: 100 };

/** The largest integer a number represents exactly, 2^53 - 1. */
const MAX_EXACT = BigInt(Number.MAX_SAFE_INTEGER);

/** The rows a statement returned and the rows it wrote. */
export interface StatementResult<Rows extends unknown[] = unknown[]> {
    /** The returned rows. */
    readonly rows: Rows;
    /** The rows the statement wrote. */
    readonly rowsWritten: number;
}

/** How statements run: behind the storage's queue, at once in its turn, or in a transaction. */
export type DurableObjectMode =
    | { readonly kind: "queued" }
    | { readonly kind: "turn" }
    | { readonly kind: "joined"; readonly transaction: StorageTransaction };

/** Statements over a Durable Object's SQLite storage. */
export class DurableObjectQuery implements SqliteQueryClient {
    /** The most values one statement binds, as Durable Object storage binds. */
    readonly limits = DURABLE_OBJECT_LIMITS;
    /** Durable Object SQLite storage has a single exclusive writer. */
    readonly isExclusive = true;
    /** Durable Object SQLite forbids TEMP triggers via SQLITE_AUTH. */
    readonly triggers = "persistent" as const;
    /** The object's one storage host, which the object's clients share. */
    readonly host: DurableObjectDatabaseHost;
    /** How the statements run. */
    readonly mode: DurableObjectMode;

    /** Create the client over the object's host, behind its queue or in its open transaction. */
    constructor(host: DurableObjectDatabaseHost, mode: DurableObjectMode) {
        this.host = host;
        this.mode = mode;
    }

    /** The object's storage. */
    get storage(): DurableObjectStorage {
        return this.host.storage;
    }

    /** Read every row as an array of values, integers as the storage returns them. */
    values(sql: string, parameters: readonly DriverValue[]): Promise<unknown[][]> {
        return this.#schedule(async () => this.#values(this.#exec(sql, parameters)).rows);
    }

    /** Read every row by column name. */
    all(sql: string, parameters: readonly DriverValue[]): Promise<unknown[]> {
        return this.#schedule(async () => this.#objects(this.#exec(sql, parameters)).rows);
    }

    /** Read every row in a form, with the rows the statement wrote. */
    read(
        sql: string,
        parameters: readonly DriverValue[],
        rows: "values" | "objects",
    ): Promise<StatementResult> {
        return this.#schedule(async () => {
            const cursor = this.#exec(sql, parameters);

            return rows === "values" ? this.#values(cursor) : this.#objects(cursor);
        });
    }

    /** Run a statement for its effect, answering how many rows it changed. */
    async run(sql: string, parameters: readonly DriverValue[]): Promise<number> {
        return await this.#schedule(
            async () => this.#objects(this.#exec(sql, parameters)).rowsWritten,
        );
    }

    /** Run a script one statement at a time. */
    async exec(script: string): Promise<void> {
        await this.#schedule(async () => {
            for (const statement of SqliteScript.statements(script)) {
                this.#objects(this.storage.sql.exec(statement));
            }
        });
    }

    /** Run work in a transaction nested in the storage's current one. */
    nest<Value>(
        _depth: number,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        return this.storage.transaction(() => operation(this));
    }

    /** Execute a statement, inlining its values when the storage cannot bind them all. */
    #exec(sql: string, parameters: readonly DriverValue[]): DurableObjectCursor {
        // bind exact integers and booleans as numbers, since the storage binds no bigints and booleans as text
        const values = parameters.map((value) => {
            if (typeof value === "boolean") {
                return value ? 1 : 0;
            }

            return typeof value === "bigint" && value >= -MAX_EXACT && value <= MAX_EXACT
                ? Number(value)
                : value;
        });

        // inline more values than the storage binds, or an integer past a number's exact range
        const isBound =
            values.length <= this.limits.variables &&
            values.every((value) => typeof value !== "bigint");

        return isBound
            ? this.storage.sql.exec(sql, ...values)
            : this.storage.sql.exec(inlined(sql, values));
    }

    /** View a blob the storage returns as an ArrayBuffer as bytes. */
    static #bytes(value: unknown): unknown {
        return value instanceof ArrayBuffer ? new Uint8Array(value) : value;
    }

    /** Read a statement's rows as arrays of values, blobs as bytes, and count them. */
    #values(cursor: DurableObjectCursor): StatementResult<unknown[][]> {
        const rows = [...cursor.raw()].map((row) =>
            row.map((value) => DurableObjectQuery.#bytes(value)),
        );
        this.host.count(cursor);

        return { rows, rowsWritten: cursor.rowsWritten };
    }

    /** Read a statement's rows by column name, blobs as bytes, and count them. */
    #objects(cursor: DurableObjectCursor): StatementResult<Record<string, unknown>[]> {
        // view each blob as bytes in place, as the rows are fresh
        const rows = cursor.toArray();
        for (const row of rows) {
            for (const [column, value] of Object.entries(row)) {
                row[column] = DurableObjectQuery.#bytes(value);
            }
        }
        this.host.count(cursor);

        return { rows, rowsWritten: cursor.rowsWritten };
    }

    /** Run work behind the queue, at once in a turn, or within an open transaction. */
    #schedule<Value>(work: () => Promise<Value>): Promise<Value> {
        // queue the work
        if (this.mode.kind === "queued") {
            return this.host.queue.run(work, this.host.environment);
        }
        // run the work of a turn at once
        else if (this.mode.kind === "turn") {
            return work();
        }
        // run the work within the open transaction
        else {
            return this.mode.transaction.within(work);
        }
    }
}

/** A connection client over Durable Object SQLite storage, one transaction at a time. */
export class DurableObjectClient extends DurableObjectQuery implements SqliteConnectionClient {
    /** The namespace of a memory database, which the client clears as it closes. */
    readonly #memory: string | undefined;

    /** Create the client over the object's host, its statements behind the host's queue. */
    constructor(host: DurableObjectDatabaseHost, memory?: string) {
        super(host, { kind: "queued" });
        this.#memory = memory;
    }

    /** Wait for the queued work, then clear a memory database's relations. */
    async close(): Promise<void> {
        await this.host.queue.run(async () => undefined, this.host.environment);
        if (this.#memory !== undefined) {
            await this.host.clear(this.#memory);
        }
    }

    /** Run work in the storage's turn, behind the queue. */
    turn<Value>(work: (turn: SqliteTurn) => Promise<Value>): Promise<Value> {
        return this.host.queue.run(
            () => work(new DurableObjectTurn(this.host)),
            this.host.environment,
        );
    }
}

/** Durable Object storage in its turn, whose statements and transactions run at once. */
export class DurableObjectTurn extends DurableObjectQuery implements SqliteTurn {
    /** Create the turn over the object's host, its statements running at once. */
    constructor(host: DurableObjectDatabaseHost) {
        super(host, { kind: "turn" });
    }

    /** Run work in a storage transaction, ignoring its requested locking. */
    transact<Value>(
        _locking: SqliteLocking,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        return this.host.transact((transaction) =>
            operation(new DurableObjectQuery(this.host, { kind: "joined", transaction })),
        );
    }
}

/** Inline a statement's values in place of its numbered markers, skipping quotes and names. */
function inlined(sql: string, parameters: readonly DriverValue[]): string {
    // copy the text, replacing each numbered marker outside quotes with its value
    let text = "";
    let quote: string | undefined;
    for (let index = 0; index < sql.length; index += 1) {
        const character = sql.charAt(index);
        const number = /^\?(\d+)/u.exec(sql.slice(index, index + 8))?.[1];

        // track the quoted text and names the markers stay out of
        if (quote !== undefined) {
            quote = character === quote ? undefined : quote;
            text += character;
        } else if (character === "'" || character === '"') {
            quote = character;
            text += character;
        }
        // write the value a marker numbers
        else if (number !== undefined) {
            text += literalOf(parameters[Number(number) - 1]);
            index += number.length;
        } else {
            text += character;
        }
    }

    return text;
}

/** Write a driver value as a SQLite literal. */
function literalOf(value: DriverValue | undefined): string {
    // write scalars
    if (value === null) {
        return "NULL";
    } else if (typeof value === "string") {
        return `'${value.replaceAll("'", "''")}'`;
    } else if (typeof value === "number" || typeof value === "bigint") {
        return value.toString();
    } else if (typeof value === "boolean") {
        return value ? "1" : "0";
    }
    // write bytes as a blob
    else if (value instanceof Uint8Array) {
        return `X'${value.toHex()}'`;
    }

    throw new TypeError("a statement has a numbered marker without a bound value");
}
