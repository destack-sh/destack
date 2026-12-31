import { sql } from "../sql/index.ts";
import { listed, Statement, textElements } from "../query/statement.ts";
import { dialectSQL, type SQL, type SQLWrapper } from "../sql/sql.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { ReplicaMark } from "../database/transaction.ts";
import { TABLE, type RowImage, Table } from "../table/table.ts";
import type { Column } from "../table/column.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { DatabaseError } from "../error/error.ts";
import { type Cache, SpanPath, abortTrace } from "@destack/environment";
import {
    LOG_EPOCH,
    LOG_CHECKPOINT,
    LOG_START,
    HISTORY_START,
    LOG_REPLICA,
    LOG,
    LOG_WINDOW_MILLISECONDS,
} from "./schema.ts";
import { describeLog } from "./schema.ts";
import { readTables } from "../migration/state.ts";
import { relation } from "../table/namespace.ts";
import type { StagedChange } from "./transaction.ts";
import { LogEntry, type LogTransaction, type LogChange, type SequencedEntry } from "./entry.ts";
import type { TailRead } from "./tail.ts";
import {
    committedEntry,
    latestOf,
    LogColumn,
    selectHead,
    type LogPosition,
    type LogReplay,
    Watermark,
} from "./position.ts";
import { Snapshot } from "./snapshot.ts";
import type { Row } from "../table/row.ts";
import { Key } from "../query/key.ts";
import {
    Change,
    type ChangePage,
    type ChangeSelection,
    type TransactionBounds,
    type TransactionPage,
    type TransactionSelection,
    type LogWrite,
    type Write,
    type LogId,
} from "./change.ts";
import {
    Digest,
    type DigestCrypto,
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
    toJsonSchema,
    Uuid,
} from "@destack/schema";

/** A named position in some tables' changes, whose checkpoint only their changes hold back. */
export type LogCursor = {
    /** The cursor's name, unique per cursor, which names its checkpoint. */
    readonly name: string;
    /** The tables whose changes the cursor reads. */
    readonly tables: readonly Table[];
};

/** Cursors as the checkpoint table stores them. */
export const LogCursor = {
    /** Write a cursor's tables as the JSON array of their SQL names. */
    tables(cursor: LogCursor): string {
        return JSON.stringify(cursor.tables.map((table) => table[TABLE].sqlName));
    },
};

/** The jobs of a checkpoint as its row stores them, by name. */
const CHECKPOINT_JOBS = schema.record(
    schema.string(),
    schema.object({
        /** When the job lists its rows next, in UTC epoch milliseconds, absent for never. */
        wake: schema.number().exactOptional(),
        /** When each key it owes a pass is due, in UTC epoch milliseconds, zero for now. */
        due: schema.record(schema.string(), schema.number()),
    }),
);

/** A checkpoint's position, with the wake and the due keys of each job that continues from it. */
export interface Checkpoint {
    /** The log sequence the checkpoint is at. */
    readonly sequence: number;
    /** The wake and the due keys of each job, by the job's name. */
    readonly jobs: Readonly<schema.Infer<typeof CHECKPOINT_JOBS>>;
}

/** A checkpoint's sequence and JSON state. */
export interface CheckpointState {
    /** The log sequence the checkpoint is at. */
    readonly sequence: number;
    /** The JSON state stored beside the sequence. */
    readonly state: JsonObject;
}

/** A cursor's claimed page: where it ends, and when it was claimed. */
export interface LogClaim {
    /** The log sequence the page ends at. */
    readonly through: number;
    /** When the page was claimed, in Unix milliseconds. */
    readonly claimedAt: number;
}

/** Claims as the checkpoint table stores them. */
export const LogClaim = {
    /** Read a claim from its checkpoint row. */
    read(row: Readonly<Record<string, unknown>>): LogClaim {
        return {
            through: LogColumn.integer(row["claim"]),
            claimedAt: LogColumn.integer(row["claimed_at"]),
        };
    },
};

/** The default page size of a log read, in changes. */
const PAGE_LIMIT = 1000;

/** The time a change may outlive its window, batching compactions, as autovacuum_naptime. */
const COMPACTION_INTERVAL_MILLISECONDS = 60_000;

/**
 * The sequences of a table that one compaction reads: at most 50 ms of the process.
 *
 * Deleting an entry writes a row of about 1 KB and up to four index entries, about 50 µs.
 */
const COMPACTION_SEQUENCES = 1000;

/** The hex digits of a layout digest: 128 bits, with negligible collisions among tables. */
const LAYOUT_LENGTH = 32;

/** The committed changes of one database, in commit order. */
export class Log {
    /** The database that stores the log. */
    readonly database: DatabaseConnection;

    /** Create the log of a database. */
    constructor(database: DatabaseConnection) {
        this.database = database;
    }

    /** Digest the layout of a table's changes: its logged columns with their kinds and values. */
    static async layout(table: Table, crypto: DigestCrypto): Promise<string> {
        const described = Object.values(table[TABLE].logged).map(({ definition }) => [
            definition.name,
            definition.kind,
            definition.nullable,
            toJsonSchema(definition.json),
        ]);

        return (await Digest.json(described, crypto)).slice(0, LAYOUT_LENGTH);
    }

    /** Digest a table's logged layout once per database connection. */
    layout(table: Table): Promise<string> {
        // reuse the layout digest computed earlier on this connection
        const cached = this.database.state.layouts.get(table);
        if (cached !== undefined) {
            return cached;
        }
        const computed = Log.layout(table, this.database.state.environment.crypto).catch(
            (error: unknown) => {
                this.database.state.layouts.delete(table);
                throw error;
            },
        );
        this.database.state.layouts.set(table, computed);

        return computed;
    }

    /** Read a table's row images before their first change between two sequences, by key. */
    async images(
        table: Table,
        after: number,
        upto: number,
    ): Promise<ReadonlyMap<string, Row | null>> {
        return imagesOf(table, await this.#range({ tables: [table], after }, upto, after));
    }

    /**
     * Memoize images through one shared memory of each table's changes.
     *
     * A reader of changes in memory never waits, as it may have the pool's last connection.
     */
    memoize(): Log["images"] {
        const known = new Map<Table, LogRange>();
        const running = new Map<Table, Promise<LogRange>>();

        return async (table, after, upto) => {
            // read nothing for an empty range
            if (upto <= after) {
                return new Map<string, Row | null>();
            }

            // read what the range lacks once the running read ends, failed or not
            let range = known.get(table) ?? { after, upto: after, changes: [] };
            if (after < range.after || upto > range.upto) {
                const last = running.get(table)?.catch(() => undefined) ?? Promise.resolve();
                const reading = last.then(async () => {
                    // start from the changes in memory by then
                    const read = known.get(table) ?? { after, upto: after, changes: [] };
                    const extended = await this.#extend(table, read, after, upto);
                    known.set(table, extended);

                    return extended;
                });
                running.set(table, reading);
                range = await reading;
            }

            // take each row's image before its first change
            const changes = range.changes.filter(
                (change) => change.sequence > after && change.sequence <= upto,
            );

            return imagesOf(table, changes);
        };
    }

    /** Read the changes a range of a table lacks between two sequences. */
    async #extend(table: Table, range: LogRange, after: number, upto: number): Promise<LogRange> {
        // read the changes before the range and after it
        const earlier =
            after < range.after
                ? await this.#range({ tables: [table], after }, range.after, after)
                : [];
        const later =
            upto > range.upto
                ? await this.#range({ tables: [table], after: range.upto }, upto, range.after)
                : [];

        return {
            after: Math.min(after, range.after),
            upto: Math.max(upto, range.upto),
            changes: [...earlier, ...range.changes, ...later],
        };
    }

    /** Forget the reads each change of some tables affects until the signal aborts. */
    async invalidate<Definition extends Table>(
        tables: readonly Definition[],
        reads: {
            /** Forget every read. */
            readonly clear: () => void;
            /** Forget the reads one change affects. */
            readonly forget: (change: Change<Definition>) => void;
        },
        signal: AbortSignal,
    ): Promise<void> {
        while (!signal.aborted) {
            // forget every read, and follow the changes committed since
            const after = (await this.position()).sequence;
            reads.clear();
            try {
                for await (const page of this.follow({ tables, after }, signal)) {
                    for (const change of page.changes) {
                        reads.forget(change);
                    }
                }
            } catch (error) {
                // start over once the changes were compacted away
                if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    throw error;
                }
            }
        }
    }

    /** Read the changes after a sequence through another by page, refusing ranges past the head. */
    async range<Definition extends Table>(
        selection: Omit<ChangeSelection<Definition>, "limit">,
        through: number,
    ): Promise<Change<Definition>[]> {
        return await this.#range(selection, through, undefined);
    }

    /** Count the rows of a table that changes after a sequence write. */
    async count(table: Table, after: number): Promise<number> {
        const [row] = await this.database.all(
            sql`
                SELECT count(DISTINCT key) AS count FROM ${sql.relation(LOG)}
                WHERE sequence > ${after} AND kind = 'change' AND "table" = ${table[TABLE].sqlName}
            `,
        );

        return LogColumn.integer(present(row, "the count of a table's changes")["count"]);
    }

    /** Read some rows of a scope as created between two sequences, the newest creation first. */
    async created(
        table: Table,
        keys: readonly Row[],
        range: { readonly scope: string; readonly after: number; readonly through: number },
    ): Promise<readonly Row[]> {
        const { dialect } = this.database;
        const rows = await CREATED.all(this.database, {
            ...range,
            table: table[TABLE].sqlName,
            keys: JSON.stringify(keys.map((key) => encodeKey(table, key, dialect))),
        });

        return rows.map((row) => {
            const change = decodeChange(LogEntry.readChange(row, dialect), table, dialect);

            return Change.image(change);
        });
    }

    /** Read the changes after a sequence through another, from a mark when rewinding to one. */
    async #range<Definition extends Table>(
        selection: Omit<ChangeSelection<Definition>, "limit">,
        through: number,
        rewound: number | undefined,
    ): Promise<Change<Definition>[]> {
        const changes: Change<Definition>[] = [];
        for (let reached = selection.after; reached < through;) {
            // read the next page, with its changes through the end
            const read = await this.#readTraced(
                "own",
                reached,
                () => this.#read({ ...selection, after: reached }, rewound, through),
                (page) => page.changes.length,
            );
            changes.push(...read.changes.filter((change) => change.sequence <= through));
            if (read.sequence <= reached) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `log read is invalid: the log ends at ${read.sequence}, before '${through}'`,
                );
            }
            reached = read.sequence;
        }

        return changes;
    }

    /** Show the database's logged columns at a position, reading rows through a cache. */
    at(position: LogPosition, images?: Log["images"], rows?: Cache<readonly Row[]>): Snapshot {
        return new Snapshot(this.database, position, images, rows);
    }

    /** Read the latest commit's position: the watch's while it knows it, else the log's head. */
    async position(): Promise<LogPosition> {
        // take the watch's position or read the head
        const { watched, version } = await this.#watched();

        // count watched and read positions on the running spans
        const { context } = this.database.state.environment.telemetry;
        SpanPath.add(context.active(), {
            "destack.log.position.watched": watched === undefined ? 0 : 1,
            "destack.log.position.read": watched === undefined ? 1 : 0,
        });

        return watched ?? (await this.#position(version));
    }

    /** Peek at the latest commit's position. */
    async peek(): Promise<LogPosition | undefined> {
        return (await this.#watched()).watched;
    }

    /** Read the position the watch knows and the SQLite data version. */
    async #watched(): Promise<{
        readonly watched: LogPosition | undefined;
        readonly version: number | undefined;
    }> {
        // take a SQLite file's watch before a transaction's writes, while no other connection committed
        const { commits } = this.database.state;
        const { transaction } = this.database.driver;
        const isSqlite = this.database.dialect === "sqlite";
        const isUnwritten =
            transaction === undefined ||
            (transaction.written.size === 0 && transaction.scripted.size === 0);
        const isExclusiveSqlite =
            isSqlite &&
            commits.isSole &&
            (this.database.state.name === "memory" ||
                this.database.driver.session.isExclusive === true);
        if (isExclusiveSqlite) {
            return { watched: isUnwritten ? commits.position : undefined, version: 0 };
        }
        const version = isSqlite ? await this.#dataVersion() : undefined;
        const sqlite = version !== undefined && isUnwritten ? commits.peek(version) : undefined;

        // take a complete PostgreSQL watch outside a transaction
        const postgres = !isSqlite && transaction === undefined ? commits.position : undefined;

        return { watched: sqlite ?? postgres, version };
    }

    /** Read the SQLite file's data version, which another connection's commit changes. */
    async #dataVersion(): Promise<number> {
        const [row] = await this.database.driver.session.values(DATA_VERSION, []);

        return LogColumn.integer(row?.[0]);
    }

    /** Run a log read in its span, recording its reader, bounds and whether it found changes. */
    #readTraced<Page extends { readonly sequence: number }>(
        reader: "tail" | "own",
        after: number,
        run: () => Promise<Page>,
        found: (page: Page) => number,
    ): Promise<Page> {
        // name the reader
        const attributes = {
            "db.namespace": this.database.state.name,
            "destack.log.reader": reader,
        };

        // read in the span, noting whether the read found changes and where it ended
        let outcome: "changes" | "empty" = "empty";
        const { scope } = this.database.state;

        return scope.span(
            "destack.log.read",
            { ...attributes, "destack.log.read.after": after },
            async (span) => {
                // read the page, then record its outcome and end
                const page = await run();
                outcome = found(page) > 0 ? "changes" : "empty";
                span.setAttribute("destack.log.read.sequence", page.sequence);

                return page;
            },
            {
                duration: {
                    attributes: () => ({ ...attributes, "destack.log.read.outcome": outcome }),
                },
            },
        );
    }

    /** Read the position of the latest commit from the log's head, at the file's data version. */
    async #position(version: number | undefined): Promise<LogPosition> {
        // read the head, with the tables written since the watch caught up on a shared log
        const { commits } = this.database.state;
        const revision = commits.revision;
        const caught = commits.caughtUp;
        const isCatching = commits.isShared && this.database.driver.transaction === undefined;
        const [row] =
            isCatching && caught !== undefined
                ? await HEAD_READS.since.all(this.database, { after: caught.sequence })
                : await HEAD_READS.head.all(this.database);
        const head = Log.#parseHead(row);
        const sequence = latestOf(head.logged, head.logStart);
        const position = { log: head.log, epoch: head.epoch, sequence };

        // catch a shared log's watch up at the head when no commit, reconnect or expiry raced
        if (isCatching && commits.revision === revision) {
            const latest = commits.caughtUp;
            // start catching up at the head, the watch having received every commit since delivery began
            if (latest === undefined) {
                commits.catchUp(position, []);
            }
            // wake every table after a restart, or once compaction removed the changes
            else if (latest.epoch !== head.epoch || latest.sequence < head.logStart) {
                commits.catchUp(position, "every");
            }
            // wake the tables of the commits the watch has yet to receive
            else if (sequence > latest.sequence) {
                commits.catchUp(position, head.written);
            }
        }

        // keep a head read outside a transaction, which sees committed entries only, after its wakes
        if (this.database.driver.transaction === undefined) {
            commits.observe(position, version, revision);
        }

        return position;
    }

    /** Read the position of some scopes' latest change to some tables, or the log start. */
    async latest(
        tables: readonly Table[] | "every",
        scopes: readonly string[],
    ): Promise<LogPosition> {
        // seek each scope's newest committed entry beside the head, in one statement
        const [row] =
            tables === "every"
                ? await HEAD_READS.latest.all(this.database, { scopes: JSON.stringify(scopes) })
                : await HEAD_READS.latestIn.all(this.database, {
                      scopes: JSON.stringify(scopes),
                      tables: JSON.stringify(tables.map((table) => table[TABLE].sqlName)),
                  });
        const head = Log.#parseHead(row);
        const changed = LogColumn.nullableInteger(row?.["changed"]);

        return { log: head.log, epoch: head.epoch, sequence: latestOf(changed, head.logStart) };
    }

    /** Parse the log's head row. */
    static #parseHead(row: Readonly<Record<string, unknown>> | undefined): LogHead {
        const written = row?.["written"];

        return {
            log: LogColumn.text(row?.["log"]),
            epoch: LogColumn.text(row?.["epoch"]),
            logged: LogColumn.nullableInteger(row?.["logged"]),
            logStart: LogColumn.integer(row?.["logStart"]),
            written: typeof written === "string" ? written.split(",") : [],
        };
    }

    /** Write as a replica: log the rows a source already derived, deriving nothing again. */
    async asReplica<Value>(run: () => Promise<Value>): Promise<Value> {
        // require an open transaction
        const transaction = this.database.driver.transaction;
        if (transaction === undefined) {
            throw new TypeError("cannot write as a replica outside a transaction");
        }

        // mark the transaction as a replica's at its first write that derives rows
        const marker = sql.relation(LOG_REPLICA);
        const mark = new ReplicaMark(() =>
            this.database.run(sql`INSERT INTO ${marker} (slot) VALUES (1)`),
        );
        transaction.replicaMark = mark;
        try {
            // run the writes, then unmark a marked transaction
            const result = await run();
            if (mark.isMarked) {
                await this.database.run(sql`DELETE FROM ${marker} WHERE slot = 1`);
            }

            return result;
        } finally {
            transaction.replicaMark = undefined;
        }
    }

    /** Block the log's other commits until this transaction ends and read the current head. */
    async lock(): Promise<LogPosition> {
        // lock and read the PostgreSQL head in one volatile call so the read sees every earlier commit
        if (this.database.dialect === "postgresql") {
            const [row] = await LOCK.all(this.database, {});

            return {
                log: LogColumn.text(row?.["log"]),
                epoch: LogColumn.text(row?.["epoch"]),
                sequence: LogColumn.integer(row?.["sequence"]),
            };
        }

        return await this.position();
    }

    /** Read the scope of the log's rows: its owner's identity. */
    async scope(): Promise<string> {
        const [row] = await this.database.execute(
            sql`SELECT scope FROM ${sql.relation(LOG_EPOCH)} WHERE slot = 1`,
            schema.object({ scope: schema.string().nullable() }),
        );

        return present(present(row, "the log's epoch").scope, "the log's scope");
    }

    /** Read the scope of the log's rows, none before the database's first migration. */
    async scopeMaybe(): Promise<string | undefined> {
        // answer none for a database without the log's epoch
        const tables = await readTables(this.database);
        if (!tables.includes(relation(LOG_EPOCH, this.database.state.namespace))) {
            return undefined;
        }

        return await this.scope();
    }

    /** Give the log a new identity at its first epoch, as for a copied template. */
    async restart(scope: string): Promise<string> {
        // write a new identity at its first epoch, in its owner's scope
        const epoch = Uuid.v7(this.database.state.environment);
        await this.database.run(
            sql`UPDATE ${sql.relation(LOG_EPOCH)} SET log = ${epoch}, epoch = ${epoch}, scope = ${scope} WHERE slot = 1`,
        );

        // forget the process's tail, cached reads and known head, which read the old log
        this.database.state.tail.reset();
        this.database.state.commits.expire();

        return epoch;
    }

    /** Start a new epoch, as after a restore or for a new session log. */
    async renew(): Promise<string> {
        // write a new epoch
        const epoch = Uuid.v7(this.database.state.environment);
        await this.database.run(
            sql`UPDATE ${sql.relation(LOG_EPOCH)} SET epoch = ${epoch} WHERE slot = 1`,
        );

        // forget the process's tail, cached reads and known head, which read the old epoch
        this.database.state.tail.reset();
        this.database.state.commits.expire();

        return epoch;
    }

    /** Read committed changes after a sequence, ending each page with a whole transaction. */
    read<Definition extends Table>(
        selection: ChangeSelection<Definition>,
    ): Promise<ChangePage<Definition>> {
        return this.#readTraced(
            "own",
            selection.after,
            () => this.#read(selection, undefined, undefined),
            (page) => page.changes.length,
        );
    }

    /** Read a page of committed changes and its bounds in one statement. */
    async #read<Definition extends Table>(
        selection: ChangeSelection<Definition>,
        rewound: number | undefined,
        through: number | undefined,
    ): Promise<ChangePage<Definition>> {
        // answer an empty page when the watch covers the range and the tables are unwritten
        const tables = new Map(selection.tables.map((table) => [table[TABLE].sqlName, table]));
        const { watched } = await this.#watched();
        const { commits } = this.database.state;
        const isUnwritten =
            watched !== undefined &&
            (through === undefined || through <= watched.sequence) &&
            (selection.after >= watched.sequence ||
                !commits.isWritten([...tables.keys()], selection.after));
        if (isUnwritten) {
            return {
                changes: [],
                sequence: Math.max(selection.after, watched.sequence),
                isLast: true,
            };
        }

        // serve covered ranges directly from the connection's shared log tail
        const isTailReadable =
            watched !== undefined &&
            commits.isComplete &&
            selection.limit === undefined &&
            (through === undefined || through <= watched.sequence);
        const cached = isTailReadable
            ? commits.tail(watched.epoch, selection.after, watched.sequence)
            : undefined;
        if (watched !== undefined && cached !== undefined) {
            const scopes = selection.scopes === undefined ? undefined : new Set(selection.scopes);
            const key = this.#key(selection);
            const matched = cached.filter(
                (entry) =>
                    tables.has(entry.table) &&
                    (scopes === undefined || (entry.scope !== null && scopes.has(entry.scope))) &&
                    (key === null || JSON.stringify(entry.key) === key),
            );
            const dialect = this.database.dialect;
            const changes = matched.map((entry) => ({
                sequence: entry.sequence,
                ...decodeChange(entry, tableOf(tables, entry.table), dialect),
            }));

            return {
                changes,
                sequence: Math.max(selection.after, watched.sequence),
                isLast: true,
                transactions: transactionsOf(matched),
            };
        }

        // read the entries and bounds in one statement
        const limit = selection.limit ?? PAGE_LIMIT;
        const rows = await this.#entries(selection, tables, selection.after, { limit });

        // require a retained sequence
        const bounds = {
            logged: LogColumn.nullableInteger(rows[0]?.["logged"]),
            logStart: LogColumn.integer(rows[0]?.["logStart"]),
            compacted: LogColumn.integer(rows[0]?.["compacted"]),
        };
        const logStart = bounds.logStart;
        const isCompacted = selection.tables.some((table) => table[TABLE].retention !== "none");
        if (
            isCompacted &&
            selection.after < logStart &&
            !(await this.#isMarked(selection.tables, rewound))
        ) {
            throw DatabaseError.of(
                "CHANGES_NOT_FOUND",
                `changes after '${selection.after}' not found: they were compacted, so list the tables again`,
            );
        }

        // complete the last transaction of a full page
        let entries = presentEntries(rows, this.database.dialect);
        const last = entries.at(-1);
        if (entries.length === limit && last !== undefined && last.transaction !== null) {
            const rest = await this.#entries(selection, tables, last.sequence, {
                transaction: last.transaction,
            });
            entries = [...entries, ...presentEntries(rest, this.database.dialect)];
        }

        // decode each entry
        const dialect = this.database.dialect;
        const changes = entries.map((entry) => ({
            sequence: entry.sequence,
            ...decodeChange(entry, tableOf(tables, entry.table), dialect),
        }));

        // skip other tables' changes unless the page is full and remember transaction headers
        const end = changes.at(-1)?.sequence ?? selection.after;
        const sequence =
            changes.length >= limit
                ? end
                : Math.max(end, latestOf(bounds.logged, bounds.compacted));
        const transactions = transactionsOf(entries);
        commits.recordTransactions(transactions.values());

        return {
            changes,
            sequence,
            isLast: changes.length < limit,
            transactions,
        };
    }

    /** Record the open transaction's actor and watermarks. */
    attribute(actor: JsonValue | null, after: readonly Watermark[]): void {
        // require an open transaction
        const transaction = this.database.driver.transaction;
        if (transaction === undefined) {
            throw new TypeError("cannot attribute a transaction outside a transaction");
        }

        // record the first attribution on the begin entry
        transaction.identity.attribute(actor, after);
    }

    /** Record a request's results on the open transaction's begin entry. */
    record(replay: LogReplay): void {
        // require an open transaction
        const transaction = this.database.driver.transaction;
        if (transaction === undefined) {
            throw new TypeError("cannot record results outside a transaction");
        }

        // record them on the begin entry
        transaction.identity.record(replay);
    }

    /** Append writes of a log-only table to the open transaction. */
    async append<Definition extends Table>(
        table: Definition,
        writes: readonly LogWrite<Definition>[],
    ): Promise<void> {
        // require an open transaction and a log-only table
        const transaction = this.database.driver.transaction;
        const definition = table[TABLE];
        if (transaction === undefined) {
            throw new TypeError("cannot append changes outside a transaction");
        } else if (definition.storage !== "log") {
            throw new TypeError(
                `cannot append changes of '${definition.sqlName}': its rows live in the table`,
            );
        }

        // encode each write as a change entry
        const { dialect } = this.database;
        const description = present(describeLog(table), `the log of '${definition.sqlName}'`);
        const scope = present(description.scope, `the scope column of '${definition.sqlName}'`);
        const changes = writes.map((write): StagedChange => {
            const row = imageOf(table, write.after, dialect);
            const before =
                write.operation === "update" ? imageOf(table, write.before, dialect) : null;

            return {
                table: definition.sqlName,
                key: description.key.map((name) => present(row[name], `key column '${name}'`)),
                operation: write.operation,
                row,
                previous: before === null ? null : changedValues(before, row),
                scope: schema.string().parse(row[scope]),
                retention: description.retention,
            };
        });

        // append them and announce the table at the commit
        await transaction.identity.append(changes);
        transaction.written.add(definition.sqlName);
    }

    /** Read a caller's request's results and steps, absent once forgotten. */
    async request(
        caller: string,
        request: string,
    ): Promise<Pick<LogReplay, "results" | "steps"> | undefined> {
        // look the request up on its unique key through its begin entry
        const [row] = await this.database.all(sql`
            SELECT results, steps FROM ${sql.relation(LOG)}
            WHERE caller = ${caller} AND request = ${request}
        `);
        if (row === undefined) {
            return undefined;
        }

        // read them, decrypting those of a request with a secret
        const { dialect } = this.database;
        const { cipher } = this.database.state;

        return {
            results: LogColumn.decrypt(row["results"], "results", cipher, dialect),
            steps: LogColumn.decrypt(row["steps"], "steps", cipher, dialect),
        };
    }

    /** List which of a caller's requests committed at or before a sequence, in commit order. */
    async requests(
        caller: string,
        requests: readonly string[],
        through: number,
    ): Promise<string[]> {
        // skip querying when no requests are checked
        const unique = [...new Set(requests)];
        if (unique.length === 0) {
            return [];
        }

        // look up matching begin entries through the unique caller-request index
        const rows = await this.database.all(sql`
            SELECT request FROM ${sql.relation(LOG)}
            WHERE caller = ${caller}
              AND request IN (${sql.join(
                  unique.map((request) => sql`${request}`),
                  sql.raw(", "),
              )})
              AND sequence <= ${through}
            ORDER BY sequence ASC
        `);

        return rows
            .map((row) => row["request"])
            .filter((request): request is string => typeof request === "string");
    }

    /** Read the watermarks some transactions follow, each once. */
    async after(transactions: readonly string[]): Promise<Watermark[]> {
        const watermarks = [...(await this.transactions(transactions)).values()].flatMap(
            (begin) => begin.after,
        );

        return [...new Map(watermarks.map((each) => [JSON.stringify(each), each])).values()];
    }

    /** Read the actors of some logged transactions, by transaction, absent for one without. */
    async actors(transactions: readonly string[]): Promise<Map<string, JsonValue>> {
        // read the begin entries with an actor
        const actors = new Map<string, JsonValue>();
        for (const [transaction, begin] of await this.transactions(transactions)) {
            if (begin.actor !== null) {
                actors.set(transaction, begin.actor);
            }
        }

        return actors;
    }

    /** Read the begin entries of some transactions by id, absent for transactions without one. */
    async transactions(transactions: readonly string[]): Promise<Map<string, LogTransaction>> {
        // serve cached immutable begin headers first, querying SQL only for the missing ones
        const unique = [...new Set(transactions)];
        if (unique.length === 0) {
            return new Map();
        }
        const { commits } = this.database.state;
        const entries = new Map<string, LogTransaction>();
        const missing: string[] = [];
        for (const id of unique) {
            const cached = commits.transaction(id);
            if (cached !== undefined) {
                entries.set(id, cached);
            } else {
                missing.push(id);
            }
        }
        if (missing.length === 0) {
            return entries;
        }

        // look each missing begin entry up on the log's key
        const rows = await this.database.all(sql`
            SELECT sequence, "transaction", actor, after, caller, request, changed_at
            FROM ${sql.relation(LOG)}
            WHERE kind = 'begin' AND sequence IN (${sql.join(
                missing.map((id) => sql`${Number(id)}`),
                sql.raw(", "),
            )})
        `);
        const loaded: LogTransaction[] = [];
        for (const row of rows) {
            const entry = LogEntry.readTransaction(row);
            if (entry.transaction !== null) {
                entries.set(entry.transaction, entry);
                loaded.push(entry);
            }
        }
        commits.recordTransactions(loaded);

        return entries;
    }

    /** Read the log id of the open transaction's latest change, zero before its first. */
    async written(): Promise<LogId> {
        // read nothing before the transaction's first write
        const active = this.database.driver.transaction;
        if (active?.identity === undefined || active.written.size + active.scripted.size === 0) {
            return 0;
        }
        const transaction = await active.identity.id();
        await active.identity.flush();

        // read the last entry
        const [row] = await this.database.all(
            this.database.dialect === "sqlite"
                ? sql`SELECT max(sequence) AS log_id FROM ${sql.relation(LOG)} WHERE sequence > ${Number(transaction)}`
                : sql`SELECT max(ordinal) AS log_id FROM ${sql.relation(`${LOG}_staged`)}(0) AS staged`,
        );

        return LogColumn.nullableInteger(row?.["log_id"]) ?? 0;
    }

    /** Read the open transaction's own changes after a log id, in write order. */
    async readTransaction<Definition extends Table>(
        selection: TransactionSelection<Definition>,
    ): Promise<TransactionPage<Definition>> {
        // read nothing before the transaction's first write
        const { dialect, state } = this.database;
        const after = selection.after ?? 0;
        const active = this.database.driver.transaction;
        if (active === undefined || (active.written.size === 0 && active.scripted.size === 0)) {
            return { changes: [], after };
        }

        // find the transaction's marker, refusing a database without a log
        const transaction = await active.identity?.id();
        if (dialect === "sqlite" && state.logging === "unlogged") {
            throw new TypeError("cannot read written changes of an unlogged database");
        }
        if (active.identity === undefined) {
            return { changes: [], after };
        }
        await active.identity.flush();

        // read the transaction's change entries in write order
        const byName = new Map(selection.tables.map((table) => [table[TABLE].sqlName, table]));
        const names = sql.join(
            [...byName.keys()].map((name) => sql`${name}`),
            sql`, `,
        );
        const changedAt = active.identity.changedAt ?? this.database.state.clock.now();
        const rows = await this.database.all(
            dialect === "sqlite"
                ? sql`
                    SELECT sequence AS log_id, sequence, "transaction", "table", key, operation, "row", previous, scope, changed_at
                    FROM ${sql.relation(LOG)}
                    WHERE sequence > ${Math.max(after, Number(transaction))} AND kind = 'change' AND "table" IN (${names})
                    ORDER BY sequence
                `
                : sql`
                    SELECT ordinal AS log_id, NULL AS sequence, NULL AS "transaction", "table", key, operation, "row", previous, scope,
                        CAST(${changedAt} AS BIGINT) AS changed_at
                    FROM ${sql.relation(`${LOG}_staged`)}(${after}) AS staged
                    WHERE "table" IN (${names})
                `,
        );

        // decode each entry, continuing after the last one read
        const changes = rows.map((row) => {
            const entry = LogEntry.readChange(row, dialect);

            return decodeChange(entry, tableOf(byName, entry.table), dialect);
        });
        const last = rows.at(-1);

        return { changes, after: last === undefined ? after : LogColumn.integer(last["log_id"]) };
    }

    /** Wait until the log includes a sequence. */
    async wait(sequence: number, signal: AbortSignal): Promise<void> {
        // wait on the connection
        if (this.database.driver.transaction) {
            throw new TypeError("cannot wait for changes inside a transaction");
        }

        await this.waitUntil(async () => await this.#includes(sequence), signal);
    }

    /** Settle once the log receives other writers' commits as they end. */
    listening(): Promise<void> {
        const { commits } = this.database.state;
        commits.listen();

        return commits.listening;
    }

    /** Wait until a check of the newly committed tables passes. */
    waitUntil(
        check: (tables: ReadonlySet<string>) => Promise<boolean>,
        signal: AbortSignal,
        options: {
            /** The commit generation already read before waiting. */
            readonly generation?: number;
            /** The tables whose commits run the check again after its first pass. */
            readonly tables?: readonly Table[];
        } = {},
    ): Promise<void> {
        // leave out the log's own checkpoints, and skip commits outside the watched tables
        const watched =
            options.tables === undefined
                ? undefined
                : new Set(options.tables.map((table) => table[TABLE].sqlName));
        let isFirst = options.generation === undefined;
        const written = async (tables: ReadonlySet<string>) => {
            // drop the log's own checkpoint table from the committed set
            const rows = new Set([...tables].filter((table) => table !== LOG_CHECKPOINT));

            // skip a commit that wrote checkpoints alone, or none of the watched tables after the first check
            if (tables.size > 0 && rows.size === 0) {
                return false;
            } else if (
                !isFirst &&
                watched !== undefined &&
                ![...rows].some((name) => watched.has(name))
            ) {
                return false;
            }
            isFirst = false;

            return await check(rows);
        };

        return this.database.state.commits.waitUntil(written, signal, options.generation);
    }

    /** Yield each page of changes past a sequence until aborted. */
    async *follow<Definition extends Table>(
        selection: ChangeSelection<Definition>,
        signal: AbortSignal,
        options: {
            /** Whether to yield each advance as a page without changes, as a keepalive. */
            readonly isAdvancing?: boolean;
        } = {},
    ): AsyncGenerator<ChangePage<Definition>> {
        // yield each page, then wait for the next commit, ending once the connection closes
        const site = abortTrace.begin();
        const tables = new Set(selection.tables.map((table) => table[TABLE].sqlName));
        const { closing } = this.database.state;
        const stopping = AbortSignal.any([signal, closing]);
        let after = selection.after;
        while (!stopping.aborted) {
            // read the next page
            const { generation } = this.database.state.commits;
            const page = await this.#next({ ...selection, after }, generation);
            if (stopping.aborted) {
                break;
            }

            // yield changes, or an advance when asked
            const isYielded =
                page.changes.length > 0 || (options.isAdvancing === true && page.sequence > after);
            after = Math.max(after, page.sequence);
            if (isYielded) {
                yield page;
            }

            // wait for a commit after the last page
            if (page.isLast) {
                await this.waitUntil(
                    async (committed) =>
                        options.isAdvancing === true
                            ? committed.size > 0 ||
                              this.database.state.commits.generation !== generation
                            : [...committed].some((table) => tables.has(table)),
                    stopping,
                    { generation },
                );
            }
        }
        abortTrace.throwIfAborted(signal, site);
        if (closing.aborted) {
            throw closing.reason;
        }
    }

    /** Read the next page a reader woken by commits sees, from the process's tail. */
    next<Definition extends Table>(
        selection: ChangeSelection<Definition>,
    ): Promise<ChangePage<Definition>> {
        return this.#next(selection, this.database.state.commits.generation);
    }

    /** Read a woken reader's next page from the process's shared tail, or on its own behind it. */
    async #next<Definition extends Table>(
        selection: ChangeSelection<Definition>,
        generation: number,
    ): Promise<ChangePage<Definition>> {
        // read inside a transaction on its own, as the tail reads committed changes only
        if (this.database.driver.transaction !== undefined) {
            return await this.read(selection);
        }

        // skip reading once the connection begins closing
        const { tail, commits, closing } = this.database.state;
        if (closing.aborted) {
            return { changes: [], sequence: selection.after, isLast: true };
        }

        // read past the tail once for every follower woken by the same commits, none at the known head
        await tail.advance(generation, selection.after, commits.position?.sequence, (from) =>
            closing.aborted
                ? Promise.resolve({ entries: [], sequence: from, logStart: from, isLast: true })
                : this.#readTraced(
                      "tail",
                      from,
                      () => this.#tailRead(from),
                      (read) => read.entries.length,
                  ),
        );

        // take the follower's tables from the tail, else read them on its own behind it
        const tables = new Map(selection.tables.map((table) => [table[TABLE].sqlName, table]));
        const scopes = selection.scopes === undefined ? undefined : new Set(selection.scopes);
        const limit = selection.limit ?? PAGE_LIMIT;
        const page = tail.page(selection.after, new Set(tables.keys()), scopes, limit);
        if (page === undefined) {
            return await this.read(selection);
        }

        // decode the follower's entries
        const dialect = this.database.dialect;
        const changes = page.entries.map((entry) => ({
            sequence: entry.sequence,
            ...decodeChange(entry, tableOf(tables, entry.table), dialect),
        }));

        return {
            changes,
            sequence: page.sequence,
            isLast: page.isLast,
            transactions: transactionsOf(page.entries),
        };
    }

    /** Read a page of every table's entries past a sequence, completing its last transaction. */
    async #tailRead(after: number): Promise<TailRead<SequencedEntry>> {
        // read a page of every table's entries and the log's bounds in one statement
        const { commits } = this.database.state;
        const beforeRevision = commits.revision;
        const rows = await ENTRY_READS.every.all(this.database, {
            after,
            limit: PAGE_LIMIT,
            transaction: null,
        });
        const logged = LogColumn.nullableInteger(rows[0]?.["logged"]);
        const logStart = LogColumn.integer(rows[0]?.["logStart"]);

        // complete the last transaction of a full page
        let entries = presentEntries(rows, this.database.dialect);
        const isLast = entries.length < PAGE_LIMIT;
        const last = entries.at(-1);
        if (!isLast && last !== undefined && last.transaction !== null) {
            const rest = await ENTRY_READS.everyRest.all(this.database, {
                after: last.sequence,
                limit: null,
                transaction: last.transaction,
            });
            entries = [...entries, ...presentEntries(rest, this.database.dialect)];
        }

        // end a full page at its last entry, else at the head, recording complete uncompacted tails
        const end = entries.at(-1)?.sequence ?? after;
        const sequence = isLast ? Math.max(end, latestOf(logged, logStart)) : end;
        commits.recordTransactions(transactionsOf(entries).values());
        const head = commits.position;
        if (
            isLast &&
            head !== undefined &&
            commits.revision === beforeRevision &&
            after >= logStart
        ) {
            commits.recordTail(head.epoch, after, sequence, entries);
        }

        return { entries, sequence, logStart, isLast };
    }

    /** Report whether the log includes a sequence, reading its head only past the announced one. */
    async #includes(sequence: number): Promise<boolean> {
        return (
            this.database.state.commits.sequence >= sequence ||
            (await this.position()).sequence >= sequence
        );
    }

    /** Place a cursor's checkpoint at a sequence, ending its claim, retaining changes a while. */
    async advance(
        cursor: LogCursor,
        sequence: number,
        expiresAt: number,
        state?: JsonObject,
    ): Promise<void> {
        const table = sql.relation(LOG_CHECKPOINT);
        // keep the stored wakes when no state is given
        if (state === undefined) {
            await this.database.run(sql`
                INSERT INTO ${table} (name, sequence, expires_at, tables)
                VALUES (${cursor.name}, ${sequence}, ${expiresAt}, ${LogCursor.tables(cursor)})
                ON CONFLICT (name) DO UPDATE SET sequence = excluded.sequence, expires_at = excluded.expires_at, tables = excluded.tables, claim = NULL, claimed_at = NULL
            `);
        }
        // write the state alongside the sequence
        else {
            await this.database.run(sql`
                INSERT INTO ${table} (name, sequence, expires_at, tables, wakes)
                VALUES (${cursor.name}, ${sequence}, ${expiresAt}, ${LogCursor.tables(cursor)}, ${JSON.stringify(state)})
                ON CONFLICT (name) DO UPDATE SET sequence = excluded.sequence, expires_at = excluded.expires_at, tables = excluded.tables, wakes = excluded.wakes, claim = NULL, claimed_at = NULL
            `);
        }
    }

    /** Place a cursor's checkpoint at its tables' oldest retained change unless placed. */
    async place(cursor: LogCursor, expiresAt: number): Promise<void> {
        await this.database.run(sql`
            INSERT INTO ${sql.relation(LOG_CHECKPOINT)} (name, sequence, expires_at, tables)
            VALUES (
                ${cursor.name},
                COALESCE((
                    SELECT max(sequence) FROM ${sql.relation(LOG_START)}
                    WHERE ${listed(sql`"table"`, sql`${LogCursor.tables(cursor)}`)}
                ), 0),
                ${expiresAt},
                ${LogCursor.tables(cursor)}
            )
            ON CONFLICT (name) DO NOTHING
        `);
    }

    /** List the names of the checkpoints starting with a prefix, in name order. */
    async checkpoints(prefix: string): Promise<string[]> {
        const rows = await this.database.all(sql`
            SELECT name FROM ${sql.relation(LOG_CHECKPOINT)}
            WHERE substr(name, 1, ${prefix.length}) = ${prefix}
            ORDER BY name
        `);

        return rows.map((row) => LogColumn.text(row["name"]));
    }

    /** Move a cursor's checkpoint from the position it read to another. */
    async move(cursor: LogCursor, from: number, to: number, expiresAt: number): Promise<void> {
        // move a checkpoint at the read position, placing a new one for a cursor from the start
        const table = sql.relation(LOG_CHECKPOINT);
        const tables = LogCursor.tables(cursor);
        const moved = await this.database.all(
            from === 0
                ? sql`
                    INSERT INTO ${table} (name, sequence, expires_at, tables)
                    VALUES (${cursor.name}, ${to}, ${expiresAt}, ${tables})
                    ON CONFLICT (name) DO UPDATE SET sequence = excluded.sequence, expires_at = excluded.expires_at, tables = excluded.tables, claim = NULL, claimed_at = NULL
                    WHERE ${table}.sequence = ${from}
                    RETURNING name
                `
                : sql`
                    UPDATE ${table} SET sequence = ${to}, expires_at = ${expiresAt}, tables = ${tables}, claim = NULL, claimed_at = NULL
                    WHERE name = ${cursor.name} AND sequence = ${from}
                    RETURNING name
                `,
        );

        // refuse a checkpoint another cursor moved since the read
        if (moved.length === 0) {
            throw DatabaseError.of(
                "UPDATE_CONFLICT",
                `cannot read from checkpoint '${cursor.name}': moved past '${from}'`,
            );
        }
    }

    /** Claim a cursor's page through a sequence unless claimed, absent once it moved on. */
    async claim(
        cursor: LogCursor,
        after: number,
        through: number,
        now: number,
        expiresAt: number,
    ): Promise<LogClaim | undefined> {
        // leave the checkpoint's claim, else claim through the sequence at the read
        const table = sql.relation(LOG_CHECKPOINT);
        const [row] = await this.database.all(
            after === 0
                ? sql`
                    INSERT INTO ${table} (name, sequence, expires_at, tables, claim, claimed_at)
                    VALUES (${cursor.name}, 0, ${expiresAt}, ${LogCursor.tables(cursor)}, ${through}, ${now})
                    ON CONFLICT (name) DO UPDATE SET
                        claim = COALESCE(${table}.claim, excluded.claim),
                        claimed_at = COALESCE(${table}.claimed_at, excluded.claimed_at)
                    WHERE ${table}.sequence = 0
                    RETURNING claim, claimed_at
                `
                : sql`
                    UPDATE ${table}
                    SET claim = COALESCE(claim, ${through}), claimed_at = COALESCE(claimed_at, ${now})
                    WHERE name = ${cursor.name} AND sequence = ${after}
                    RETURNING claim, claimed_at
                `,
        );

        return row === undefined ? undefined : LogClaim.read(row);
    }

    /** Read a cursor's claimed page, absent while it claims none. */
    async claimed(name: string): Promise<LogClaim | undefined> {
        const [row] = await this.database.all(
            sql`SELECT claim, claimed_at FROM ${sql.relation(LOG_CHECKPOINT)} WHERE name = ${name} AND claim IS NOT NULL`,
        );

        return row === undefined ? undefined : LogClaim.read(row);
    }

    /** Read a reader's checkpoint, absent without one. */
    async checkpoint(name: string): Promise<number | undefined> {
        const [row] = await this.database.all(
            sql`SELECT sequence FROM ${sql.relation(LOG_CHECKPOINT)} WHERE name = ${name}`,
        );

        return row === undefined ? undefined : LogColumn.integer(row["sequence"]);
    }

    /** Read a reader's checkpoint sequence and JSON state, absent without one. */
    async checkpointState(name: string): Promise<CheckpointState | undefined> {
        // read the checkpoint row and parse its stored JSON object
        const [row] = await this.database.all(
            sql`SELECT sequence, wakes FROM ${sql.relation(LOG_CHECKPOINT)} WHERE name = ${name}`,
        );
        if (row === undefined) {
            return undefined;
        }
        const state = JsonValue.object(JsonValue.parse(LogColumn.text(row["wakes"])));

        return { sequence: LogColumn.integer(row["sequence"]), state };
    }

    /** Move cursors' checkpoints forward to their sequences in one statement, never backward. */
    async forward(cursors: readonly (LogCursor & Checkpoint)[], expiresAt: number): Promise<void> {
        // write no cursors without a statement
        if (cursors.length === 0) {
            return;
        }
        const table = sql.relation(LOG_CHECKPOINT);
        const rows = sql.join(
            cursors.map(
                (cursor) =>
                    sql`(${cursor.name}, ${cursor.sequence}, ${expiresAt}, ${LogCursor.tables(cursor)}, ${JSON.stringify(cursor.jobs)})`,
            ),
            sql`, `,
        );
        await this.database.run(sql`
            INSERT INTO ${table} (name, sequence, expires_at, tables, wakes) VALUES ${rows}
            ON CONFLICT (name) DO UPDATE SET sequence = excluded.sequence, expires_at = excluded.expires_at, tables = excluded.tables, wakes = excluded.wakes
            WHERE ${table}.sequence <= excluded.sequence
        `);
    }

    /** Read several checkpoints by name in one statement: their sequences, tables and jobs. */
    async checkpointed(
        names: readonly string[],
    ): Promise<Map<string, Checkpoint & { readonly tables: readonly string[] }>> {
        // answer no names without a statement
        if (names.length === 0) {
            return new Map();
        }
        const named = sql.join(
            names.map((name) => sql`${name}`),
            sql`, `,
        );
        const rows = await this.database.all(
            sql`SELECT name, sequence, tables, wakes FROM ${sql.relation(LOG_CHECKPOINT)} WHERE name IN (${named})`,
        );

        return new Map(
            rows.map((row) => [
                LogColumn.text(row["name"]),
                {
                    sequence: LogColumn.integer(row["sequence"]),
                    tables: schema
                        .array(schema.string())
                        .parse(JSON.parse(LogColumn.text(row["tables"]))),
                    jobs: CHECKPOINT_JOBS.parse(JSON.parse(LogColumn.text(row["wakes"]))),
                },
            ]),
        );
    }

    /** Check whether a rewind reads complete history tables alone from a position a row has. */
    async #isMarked(tables: readonly Table[], rewound: number | undefined): Promise<boolean> {
        // require history tables alone
        const isHistory = tables.every((table) => table[TABLE].retention === "history");
        if (rewound === undefined || !isHistory) {
            return false;
        }

        // require a history that starts by the position
        const names = tables.map((table) => sql`${table[TABLE].sqlName}`);
        const [later] = await this.database.all(
            sql`SELECT 1 AS later FROM ${sql.relation(HISTORY_START)} WHERE "table" IN (${sql.join(names, sql`, `)}) AND sequence > ${rewound} LIMIT 1`,
        );
        if (later !== undefined) {
            return false;
        }

        // find a row with the position
        const dialect = this.database.dialect;
        const found = this.#positions().map(
            ({ table, column }) =>
                sql`SELECT 1 AS marked FROM ${table} WHERE ${column.sequence(dialect)} = ${rewound}`,
        );
        if (found.length === 0) {
            return false;
        }
        const rows = await this.database.all(sql`${sql.join(found, sql` UNION ALL `)} LIMIT 1`);

        return rows.length > 0;
    }

    /** List the columns holding log positions, whose rows the history tables keep. */
    #positions(): { readonly table: Table; readonly column: Column }[] {
        return this.database.state.tables.flatMap((table) =>
            Object.values(table[TABLE].columns)
                .filter((column) => column.definition.isPosition === true)
                .map((column) => ({ table, column })),
        );
    }

    /** Drop a checkpoint and its claim, retaining no more changes for it. */
    async drop(name: string): Promise<void> {
        await this.database.run(
            sql`DELETE FROM ${sql.relation(LOG_CHECKPOINT)} WHERE name = ${name}`,
        );
    }

    /**
     * Delete old changes no checkpoint of their table keeps; answer when compacting is due again.
     *
     * It is due again at once while a table has expired changes past the range it read.
     * History tables keep the changes that rewind their rows to each mark.
     */
    async compact(before: number, now: number): Promise<number | undefined> {
        // list the logged tables with each table's window, returning early when none are logged
        const window = now - before;
        const logged = this.database.state.tables
            .filter((table) => table[TABLE].retention !== "none")
            .map((table) => {
                const own = table[TABLE].window;

                return {
                    name: table[TABLE].sqlName,
                    retention: table[TABLE].retention,
                    window: own !== undefined && own < window ? own : window,
                };
            });
        if (logged.length === 0) {
            return undefined;
        }
        const targetValues = sql.join(
            logged.map(
                ({ name, window: tableWindow }) => sql`(${name}, CAST(${tableWindow} AS BIGINT))`,
            ),
            sql`, `,
        );
        const byTable = new Map(logged.map((entry) => [entry.name, entry]));

        // compact expired entries, drop cached log state and notify peers of the new log start
        let isCompacted = false;
        const due = await this.database.transaction(async (transaction) => {
            // inspect each table's oldest uncompacted change via the table index, finding removable sequences only when expired
            const log = sql.relation(LOG);
            const starts = sql.relation(LOG_START);
            const { next, expired } = await Log.#heads(
                transaction,
                targetValues,
                byTable,
                sql`'window', 'checkpoint', 'history'`,
                now,
            );
            if (expired.length === 0) {
                return next;
            }
            isCompacted = true;
            // cap each expired table at its removable commit and live checkpoints
            const checkpoints = sql.relation(LOG_CHECKPOINT);
            const isHeld = sql`expired.retention = 'checkpoint'`;
            const isUnexpiredByAge = sql`EXISTS (
                SELECT 1 FROM ${log} AS entry
                WHERE entry.kind = 'change'
                    AND entry."table" = expired."table"
                    AND entry.sequence > checkpoint.sequence
                    AND entry.sequence <= expired.max_sequence
                    AND entry.changed_at >= ${now - LOG_WINDOW_MILLISECONDS}
            )`;
            const held = sql`(
                SELECT min(checkpoint.sequence) FROM ${checkpoints} AS checkpoint
                WHERE (checkpoint.expires_at > ${now} OR (checkpoint.expires_at = 0 AND ${isUnexpiredByAge}) OR ${isHeld})
                    AND ${listed(sql`expired."table"`, sql`checkpoint.tables`)}
            )`;
            const started = sql`start.sequence`;
            const removable = sql`(SELECT min(sequence) FROM ${log} WHERE kind = 'commit' AND sequence > expired.max_sequence)`;
            const unheld = sql`CASE WHEN ${isHeld} THEN COALESCE(${started}, 0) ELSE ${removable} END`;
            const cap = dialectSQL({
                sqlite: sql`min(${removable}, COALESCE(${held}, ${unheld}))`,
                postgresql: sql`LEAST(${removable}, COALESCE(${held}, ${unheld}))`,
            });
            const expiredValues = sql.join(
                expired.map(
                    ({ table, retention, removable: maxSequence }) =>
                        sql`(${table}, ${retention}, CAST(${maxSequence} AS BIGINT))`,
                ),
                sql`, `,
            );
            const rows = await transaction.all(sql`
                WITH expired ("table", retention, max_sequence) AS (VALUES ${expiredValues})
                SELECT expired."table" AS "table", ${cap} AS cap, ${started} AS "logStart"
                FROM expired
                LEFT JOIN ${starts} AS start ON start."table" = expired."table"
            `);
            const caps = rows
                .map((row) => ({
                    table: LogColumn.text(row["table"]),
                    through: LogColumn.integer(row["cap"]),
                    logStart: LogColumn.nullableInteger(row["logStart"]) ?? 0,
                }))
                .filter(({ through, logStart }) => through > logStart);
            if (caps.length === 0) {
                return next;
            }

            // record each table's new log start
            const byName = new Map(expired.map((each) => [each.table, each]));
            await transaction.run(sql`
                INSERT INTO ${starts} ("table", sequence)
                VALUES ${sql.join(
                    caps.map(({ table, through }) => sql`(${table}, CAST(${through} AS BIGINT))`),
                    sql`, `,
                )}
                ON CONFLICT ("table") DO UPDATE SET sequence = excluded.sequence
            `);

            // remove each table's changes between its log starts through the table index
            for (const { table, logStart, through } of caps) {
                await transaction.run(sql`
                    DELETE FROM ${log}
                    WHERE kind = 'change' AND "table" = ${table}
                        AND sequence > ${logStart} AND sequence <= ${through}
                        AND retention IN ('window', 'checkpoint')
                `);
            }

            // keep each history row's first change after each mark: its image rewinds the row to the mark
            const histories = new Set(
                this.database.state.tables
                    .filter((table) => table[TABLE].retention === "history")
                    .map((table) => table[TABLE].sqlName),
            );
            const dialect = this.database.dialect;
            const positions = this.#positions().map(
                ({ table, column }) =>
                    sql`SELECT ${column.sequence(dialect)} AS sequence FROM ${table} WHERE ${column} IS NOT NULL`,
            );
            const marks =
                positions.length === 0
                    ? sql`(SELECT CAST(NULL AS BIGINT) AS sequence WHERE 1 = 0)`
                    : sql`(${sql.join(positions, sql` UNION ALL `)})`;
            const kept = sql`(
                SELECT max(sequence) FROM ${log} AS kept
                WHERE kept.kind = 'change' AND kept.retention = 'history'
                    AND kept."table" = entry."table" AND kept.key = entry.key AND kept.sequence <= entry.start
            )`;
            const earlier = sql`COALESCE(entry.earlier, ${kept}, -1)`;
            const isThinned = caps.some(({ table }) => histories.has(table));
            if (isThinned) {
                const capped = sql`WITH caps ("table", start, cap) AS (VALUES ${sql.join(
                    caps.map(
                        ({ table, logStart, through }) =>
                            sql`(${table}, CAST(${logStart} AS BIGINT), CAST(${through} AS BIGINT))`,
                    ),
                    sql`, `,
                )})`;
                await transaction.run(sql`
                ${capped}
                DELETE FROM ${log}
                WHERE sequence IN (
                    SELECT entry.sequence FROM (
                        SELECT changed.sequence, changed."table", changed.key, caps.start,
                            LAG(changed.sequence) OVER (PARTITION BY changed."table", changed.key ORDER BY changed.sequence) AS earlier
                        FROM ${log} AS changed
                        JOIN caps ON caps."table" = changed."table"
                        WHERE changed.kind = 'change' AND changed.retention = 'history'
                            AND changed.sequence > caps.start AND changed.sequence <= caps.cap
                    ) AS entry
                    WHERE NOT EXISTS (
                        SELECT 1 FROM ${marks} AS mark
                        WHERE mark.sequence >= ${earlier} AND mark.sequence < entry.sequence
                    )
                )
            `);
            }

            // remove the empty transactions of each table's range and at its earlier log start
            for (const { table, logStart, through } of caps) {
                const { oldest } = present(byName.get(table), `the expired table '${table}'`);
                await Log.#deleteEmpty(transaction, { start: logStart, after: oldest, through });
            }

            // continue at once with a table's expired changes past the range
            const isCut = caps.some(({ table, through }) => {
                const range = present(byName.get(table), `the expired table '${table}'`);

                return !range.isLast && through >= range.removable;
            });
            if (isCut) {
                return now;
            }

            // forget the requests past the window
            const forgotten = await transaction.all(sql`
                UPDATE ${log} SET caller = NULL, request = NULL, results = NULL, steps = NULL
                WHERE request IS NOT NULL AND results IS NOT NULL AND changed_at < ${before}
                RETURNING sequence
            `);

            // remove their empty transactions
            const sequences = forgotten
                .map((row) => LogColumn.integer(row["sequence"]))
                .toSorted((left, right) => left - right);
            const [oldest, latest] = [sequences.at(0), sequences.at(-1)];
            if (oldest !== undefined && latest !== undefined) {
                await Log.#deleteEmpty(transaction, {
                    start: oldest,
                    after: oldest,
                    through: latest,
                });
            }

            // read when the next windowed change left is due via the table index
            const remaining = await Log.#heads(
                transaction,
                targetValues,
                byTable,
                sql`'window', 'history'`,
            );

            return remaining.next;
        });
        if (isCompacted) {
            this.database.state.commits.clearLog();
            const compacted = new Set([LOG_START]);
            this.database.state.commits.notify(compacted, compacted);
        }

        return due;
    }

    /** Read each table's oldest uncompacted change and any expired sequence via the index. */
    static async #heads(
        transaction: Pick<DatabaseConnection, "all">,
        targetValues: SQL,
        byTable: ReadonlyMap<string, { readonly retention: string; readonly window: number }>,
        retentions: SQL,
        now?: number,
    ): Promise<{
        readonly next: number | undefined;
        readonly expired: readonly {
            readonly table: string;
            readonly retention: string;
            readonly oldest: number;
            readonly removable: number;
            readonly isLast: boolean;
        }[];
    }> {
        // seek each table's first uncompacted entry, reading a range of expired tables only when asked
        const log = sql.relation(LOG);
        const starts = sql.relation(LOG_START);
        const removableColumns =
            now === undefined
                ? sql.empty()
                : sql`,
                    CASE
                        WHEN "oldestAt" < ${now} - "tableWindow" THEN (
                            SELECT max(entry.sequence)
                            FROM ${log} AS entry
                            WHERE entry.kind = 'change'
                                AND entry."table" = heads."table"
                                AND entry.sequence >= heads."oldestSequence"
                                AND entry.sequence < heads."oldestSequence" + ${COMPACTION_SEQUENCES}
                                AND entry.retention IN (${retentions})
                                AND entry.changed_at < ${now} - heads."tableWindow"
                        )
                    END AS "removableSequence",
                    CASE
                        WHEN "oldestAt" < ${now} - "tableWindow" THEN (
                            SELECT entry.changed_at
                            FROM ${log} AS entry
                            WHERE entry.kind = 'change'
                                AND entry."table" = heads."table"
                                AND entry.sequence >= heads."oldestSequence" + ${COMPACTION_SEQUENCES}
                                AND entry.retention IN (${retentions})
                            ORDER BY entry.sequence ASC
                            LIMIT 1
                        )
                    END AS "followingAt"`;
        const first = sql`
                        FROM ${log} AS entry
                        WHERE entry.kind = 'change'
                            AND entry."table" = targets."table"
                            AND entry.sequence > COALESCE(start.sequence, 0)
                            AND entry.retention IN (${retentions})
                        ORDER BY entry.sequence ASC
                        LIMIT 1`;
        const rows = await transaction.all(sql`
            WITH targets ("table", table_window) AS (VALUES ${targetValues}),
            heads AS (
                SELECT
                    targets."table" AS "table",
                    targets.table_window AS "tableWindow",
                    (
                        SELECT entry.changed_at ${first}
                    ) AS "oldestAt",
                    (
                        SELECT entry.sequence ${first}
                    ) AS "oldestSequence"
                FROM targets
                LEFT JOIN ${starts} AS start ON start."table" = targets."table"
            )
            SELECT "table", "oldestAt", "oldestSequence"${removableColumns}
            FROM heads
        `);

        // compute the earliest due time and collect tables with expired changes
        let next: number | undefined;
        const expired: {
            readonly table: string;
            readonly retention: string;
            readonly oldest: number;
            readonly removable: number;
            readonly isLast: boolean;
        }[] = [];
        for (const row of rows) {
            const table = LogColumn.text(row["table"]);
            const meta = byTable.get(table);
            if (meta === undefined) {
                continue;
            }
            const oldestAt = LogColumn.nullableInteger(row["oldestAt"]);
            if (oldestAt !== null) {
                const dueAt = oldestAt + meta.window + COMPACTION_INTERVAL_MILLISECONDS;
                next = next === undefined ? dueAt : Math.min(next, dueAt);
            }
            const removable =
                now === undefined ? null : LogColumn.nullableInteger(row["removableSequence"]);
            if (now !== undefined && removable !== null) {
                const followingAt = LogColumn.nullableInteger(row["followingAt"]);
                const isLast = followingAt === null || followingAt >= now - meta.window;
                const oldest = LogColumn.integer(row["oldestSequence"]);
                expired.push({ table, retention: meta.retention, oldest, removable, isLast });
            }
        }

        return { next, expired };
    }

    /**
     * Delete the begin and commit entries of a range's transactions without changes or a request.
     *
     * The range is the commit at its start and those after an entry through another's commit.
     * The commit at the log's head stays, as it is the log's position.
     */
    static async #deleteEmpty(
        transaction: Pick<DatabaseConnection, "run">,
        range: { readonly start: number; readonly after: number; readonly through: number },
    ): Promise<void> {
        // match each commit entry that its begin entry or another transaction precedes
        const log = sql.relation(LOG);
        const { start, after, through } = range;
        await transaction.run(sql`
            WITH empty AS (
                SELECT closed.sequence AS closed,
                    CASE WHEN previous."transaction" = closed."transaction" THEN previous.sequence END AS opened
                FROM ${log} AS closed
                LEFT JOIN ${log} AS previous ON previous.sequence = (
                    SELECT max(earlier.sequence) FROM ${log} AS earlier
                    WHERE earlier.sequence < closed.sequence
                )
                WHERE closed.kind = 'commit'
                    AND (closed.sequence = ${start} OR (
                        closed.sequence > ${after} AND closed.sequence <= (
                            SELECT min(sequence) FROM ${log} WHERE kind = 'commit' AND sequence >= ${through}
                        )
                    ))
                    AND (
                        previous.sequence IS NULL
                        OR previous."transaction" <> closed."transaction"
                        OR (previous.kind = 'begin' AND previous.results IS NULL)
                    )
            )
            DELETE FROM ${log}
            WHERE sequence IN (
                SELECT opened FROM empty WHERE opened IS NOT NULL
                UNION ALL
                SELECT closed FROM empty
                WHERE closed < (SELECT max(sequence) FROM ${log} WHERE kind = 'commit')
            )
        `);
    }

    /** Compact once due, answering the moment after which compacting is due again. */
    async compactIfDue(window: number, due: number, now: number): Promise<number> {
        // wait until past due, when the oldest change is older than the window
        if (now <= due) {
            return due;
        }

        // compact, then wait for the next change left to expire, else a whole window
        const next = await this.compact(now - window, now);

        return next !== undefined && next >= now ? next : now + window;
    }

    /** Read the positions and times of a change's transaction. */
    async bounds(sequence: number): Promise<TransactionBounds> {
        // read the begin and commit entries around the entry
        const log = sql.relation(LOG);
        const [row] = await this.database.all(sql`
            SELECT started.sequence AS first, committed.sequence AS last,
                started.changed_at AS "startedAt", committed.changed_at AS "committedAt"
            FROM ${log} AS entry
            JOIN ${log} AS started ON started.sequence = (
                SELECT max(sequence) FROM ${log} WHERE sequence <= entry.sequence AND kind = 'begin'
            )
            JOIN ${log} AS committed ON committed.sequence = (
                SELECT min(sequence) FROM ${log} WHERE sequence >= entry.sequence AND kind = 'commit'
            )
            WHERE entry.sequence = ${sequence}
        `);
        const bounds = {
            first: LogColumn.nullableInteger(row?.["first"]),
            last: LogColumn.nullableInteger(row?.["last"]),
            startedAt: LogColumn.nullableInteger(row?.["startedAt"]),
            committedAt: LogColumn.nullableInteger(row?.["committedAt"]),
        };
        if (
            bounds.first === null ||
            bounds.last === null ||
            bounds.startedAt === null ||
            bounds.committedAt === null
        ) {
            throw DatabaseError.of("CHANGES_NOT_FOUND", `change ${sequence} not found`);
        }

        return {
            before: bounds.first - 1,
            after: bounds.last,
            startedAt: bounds.startedAt,
            committedAt: bounds.committedAt,
        };
    }

    /** Read log entries after a sequence, or one transaction's rest, with the bounds. */
    async #entries(
        selection: ChangeSelection<Table>,
        tables: ReadonlyMap<string, Table>,
        after: number,
        options: { readonly limit?: number; readonly transaction?: string },
    ): Promise<Record<string, unknown>[]> {
        // read through the statement of the selection's shape
        const isScoped = selection.scopes !== undefined;
        const key = this.#key(selection);
        const isKeyed = key !== null;
        const statement =
            options.transaction === undefined
                ? isKeyed
                    ? ENTRY_READS.keyedPage
                    : isScoped
                      ? ENTRY_READS.scopedPage
                      : ENTRY_READS.page
                : isKeyed
                  ? ENTRY_READS.keyedRest
                  : isScoped
                    ? ENTRY_READS.scopedRest
                    : ENTRY_READS.rest;

        return statement.all(this.database, {
            after,
            tables: JSON.stringify([...tables.keys()]),
            scopes: JSON.stringify(selection.scopes ?? []),
            limit: options.limit ?? null,
            transaction: options.transaction ?? null,
            key,
        });
    }

    /** Encode a selection's row key as the log records it, null without one. */
    #key(selection: ChangeSelection<Table>): string | null {
        // read every row without a key
        const { key, tables, scopes } = selection;
        if (key === undefined) {
            return null;
        }

        // require one table and listed scopes
        const [table] = tables;
        if (table === undefined || tables.length > 1 || scopes === undefined) {
            throw new TypeError("cannot read a row's changes outside listed scopes of one table");
        }

        // encode the key columns in key order
        return JSON.stringify(encodeKey(table, key, this.database.dialect));
    }
}

/** The changes of one table between two sequences. */
interface LogRange {
    /** The sequence before the first change. */
    readonly after: number;
    /** The last sequence read. */
    readonly upto: number;
    /** The changes in commit order. */
    readonly changes: readonly Change[];
}

/** The log's head row: its log, epoch, latest sequence, log start and written tables. */
interface LogHead {
    /** The log's identifier. */
    readonly log: string;
    /** The log's epoch. */
    readonly epoch: string;
    /** The latest logged sequence, null before the first commit. */
    readonly logged: number | null;
    /** The sequence compaction removed the changes up to. */
    readonly logStart: number;
    /** The SQL names of the tables commits after a sequence wrote, empty when unread. */
    readonly written: readonly string[];
}

/** The statements reading the log's head alone, or with the tables or scopes changed. */
const HEAD_READS = {
    head: new Statement((_value, { dialect }) => selectHead(dialect)),
    since: new Statement(
        (value, { dialect }) =>
            sql`${selectHead(dialect)}, (SELECT ${
                dialect === "sqlite"
                    ? sql`group_concat(DISTINCT "table")`
                    : sql`string_agg(DISTINCT "table", ',')`
            } FROM ${sql.relation(LOG)} WHERE sequence > ${value("after")}) AS written`,
    ),
    latest: latestRead(false),
    latestIn: latestRead(true),
};

/** The pragma reading a SQLite file's data version, which another connection's commit changes. */
const DATA_VERSION = "PRAGMA data_version";

/** The statement taking the log's commit lock and reading its head in PostgreSQL. */
const LOCK = new Statement(
    () => sql`SELECT log, epoch, sequence FROM ${sql.relation(`${LOG}_lock`)}()`,
);

/** The statements reading log entries after a sequence: a page or a transaction's rest. */
const ENTRY_READS = {
    page: entryRead({ tables: "listed", isScoped: false, isKeyed: false, part: "page" }),
    scopedPage: entryRead({ tables: "listed", isScoped: true, isKeyed: false, part: "page" }),
    keyedPage: entryRead({ tables: "listed", isScoped: true, isKeyed: true, part: "page" }),
    rest: entryRead({ tables: "listed", isScoped: false, isKeyed: false, part: "rest" }),
    scopedRest: entryRead({ tables: "listed", isScoped: true, isKeyed: false, part: "rest" }),
    keyedRest: entryRead({ tables: "listed", isScoped: true, isKeyed: true, part: "rest" }),
    every: entryRead({ tables: "every", isScoped: false, isKeyed: false, part: "page" }),
    everyRest: entryRead({ tables: "every", isScoped: false, isKeyed: false, part: "rest" }),
};

/** The statement reading the inserts of some row keys in a scope, the newest first. */
const CREATED = new Statement(
    (value) => sql`
        SELECT sequence, "transaction", "table", key, operation, "row", previous, scope, changed_at
        FROM ${sql.relation(LOG)}
        WHERE sequence > ${value("after")} AND sequence <= ${value("through")}
            AND kind = 'change' AND operation = 'insert'
            AND "table" = ${value("table")} AND scope = ${value("scope")}
            AND key IN (${dialectSQL({
                sqlite: sql`SELECT value FROM json_each(${value("keys")})`,
                postgresql: sql`SELECT value FROM jsonb_array_elements(${value("keys")}::JSONB)`,
            })})
        ORDER BY sequence DESC
    `,
);

/** Which entries a read takes: its tables, whether in listed scopes only, and which part. */
interface EntryShape {
    /** The tables read: those the selection lists, or every table, as a shared tail reads. */
    readonly tables: "listed" | "every";
    /** Whether the read keeps the listed scopes only. */
    readonly isScoped: boolean;
    /** Whether the read selects one row's changes. */
    readonly isKeyed: boolean;
    /** A page up to a limit, or the rest of one transaction. */
    readonly part: "page" | "rest";
}

/** Build the statement reading the head and some scopes' latest committed change. */
function latestRead(isListed: boolean): Statement {
    return new Statement((value, { dialect }) => {
        // seek each scope's newest committed change on the scope index
        const log = sql.relation(LOG);
        const inTables = isListed ? sql`AND ${listed(sql`"table"`, value("tables"))}` : sql``;
        const seek = sql`(SELECT sequence FROM ${log} AS entry
            WHERE scope = wanted.value ${inTables}
                AND ${committedEntry(dialect, sql`entry`)}
            ORDER BY sequence DESC LIMIT 1)`;

        // answer the commit of the newest one
        const newest = sql`(SELECT max(${seek}) FROM ${textElements(value("scopes"), "wanted")})`;

        return sql`${selectHead(dialect)}, (SELECT min(sequence) FROM ${log} WHERE kind = 'commit' AND sequence > ${newest}) AS changed`;
    });
}

/** Build the statement reading log entries after a sequence. */
function entryRead(shape: EntryShape): Statement {
    // select the bounds and entries, a transaction's up to the next commit
    const log = sql.relation(LOG);
    const end = (after: SQLWrapper) =>
        sql`COALESCE((SELECT sequence FROM ${log} WHERE sequence > ${after} AND kind = 'commit' ORDER BY sequence LIMIT 1), ${Number.MAX_SAFE_INTEGER})`;

    return new Statement(
        (value) => sql`
            WITH bounds AS (
                SELECT
                    (SELECT max(sequence) FROM ${log}) AS logged,
                    COALESCE((
                        SELECT max(sequence) FROM ${sql.relation(LOG_START)}
                        ${shape.tables === "listed" ? sql`WHERE ${listed(sql`"table"`, value("tables"))}` : sql``}
                    ), 0) AS "logStart",
                    COALESCE((SELECT max(sequence) FROM ${sql.relation(LOG_START)}), 0) AS compacted
            ), entries AS (
                SELECT sequence, "transaction", "table", key, operation, "row", previous, scope, changed_at
                FROM ${log}
                WHERE sequence > ${value("after")} AND kind = 'change'
                    ${shape.part === "rest" ? sql`AND "transaction" = ${value("transaction")} AND sequence < ${end(value("after"))}` : sql``}
                    ${shape.tables === "listed" ? sql`AND ${listed(sql`"table"`, value("tables"))}` : sql``}
                    ${shape.isScoped ? sql`AND ${listed(sql`scope`, value("scopes"))}` : sql``}
                    ${shape.isKeyed ? keyed(value("key")) : sql``}
                ORDER BY sequence
                ${shape.part === "rest" ? sql`` : sql`LIMIT ${value("limit")}`}
            )
            SELECT bounds.logged, bounds."logStart", bounds.compacted, entries.*,
                begin.sequence AS begin_sequence,
                begin.after,
                begin.caller,
                begin.request
            FROM bounds
            LEFT JOIN entries ON 1 = 1
            LEFT JOIN ${log} AS begin
                ON begin.sequence = ${dialectSQL({
                    sqlite: sql`CAST(entries."transaction" AS INTEGER)`,
                    postgresql: sql`CAST(entries."transaction" AS BIGINT)`,
                })} AND begin.kind = 'begin'
            ORDER BY entries.sequence
        `,
    );
}

/** Match the entries of one row key. */
function keyed(key: SQLWrapper): SQLWrapper {
    return dialectSQL({
        sqlite: sql`AND key = json(${key})`,
        postgresql: sql`AND key = ${key}::JSONB`,
    });
}

/** Decode a log entry through its table's columns. */
function decodeChange<Definition extends Table>(
    entry: Pick<
        LogChange,
        "transaction" | "table" | "key" | "operation" | "row" | "previous" | "scope" | "changedAt"
    >,
    table: Definition,
    dialect: Dialect,
): Write<Definition> {
    // decode the key, and the row after the change and before an update
    const key = decodeKey(table, entry.key, dialect);
    const logged = decodeLogged(table, entry.row, dialect);
    const common = {
        transaction: entry.transaction,
        table,
        key,
        scope: entry.scope,
        changedAt: entry.changedAt,
    };

    // take the row after an insert, before a deletion, and both around an update
    if (entry.operation === "insert") {
        return { ...common, operation: "insert", after: logged };
    } else if (entry.operation === "delete") {
        return { ...common, operation: "delete", before: logged };
    }
    const before = decodeLogged(table, { ...entry.row, ...entry.previous }, dialect);

    return { ...common, operation: "update", before, after: logged };
}

/** Encode a row's key columns in key order, as the log records them. */
function encodeKey(table: Table, key: Row, dialect: Dialect): readonly JsonValue[] {
    const image = imageOf(table, key, dialect);
    const description = present(describeLog(table), `the log of '${table[TABLE].sqlName}'`);

    return description.key.map((name) => present(image[name], `key column '${name}'`));
}

/** Encode a row's logged values as the change triggers do. */
function imageOf(
    table: Table,
    row: Readonly<Record<string, unknown>>,
    dialect: Dialect,
): JsonObject {
    return Object.fromEntries(
        Object.entries(table[TABLE].logged).map(([property, column]): [string, JsonValue] => {
            // record a missing value as null
            const { definition } = column;
            const value = row[property];
            if (value === null || value === undefined) {
                return [definition.name, null];
            }

            // encode each value as the change triggers do
            const encoded = definition.encode(value, dialect);
            if (definition.kind === "json" && dialect === "postgresql") {
                return [definition.name, schema.json().parse(JSON.parse(String(encoded)))];
            } else if (definition.kind === "bigint" || definition.kind === "numeric") {
                return [definition.name, String(encoded)];
            } else if (encoded instanceof Uint8Array) {
                return [definition.name, encoded.toHex()];
            } else if (typeof encoded === "bigint") {
                return [definition.name, String(encoded)];
            }

            return [definition.name, encoded];
        }),
    );
}

/** Take the prior values of the columns an update changed. */
function changedValues(before: JsonObject, after: JsonObject): JsonObject {
    const changed: Record<string, JsonValue> = {};
    for (const [name, value] of Object.entries(before)) {
        if (value !== undefined && !JsonValue.equals(value, after[name] ?? null)) {
            changed[name] = value;
        }
    }

    return changed;
}

/** Decode a logged row's values by column name through its logged columns. */
function decodeLogged<Definition extends Table>(
    table: Definition,
    row: Readonly<Record<string, unknown>>,
    dialect: Dialect,
): RowImage<Definition> & Row {
    const decoded = Object.fromEntries(
        Object.entries(table[TABLE].logged).map(([property, column]) => {
            // read a column added after the change as null
            const value = row[column.definition.name];
            if (value === null || value === undefined) {
                return [property, null];
            }

            // decode bytes from hexadecimal text and other values by their column
            return [
                property,
                column.definition.kind === "binary"
                    ? Uint8Array.fromHex(LogColumn.text(value))
                    : column.definition.decode(value, dialect),
            ];
        }),
    );

    return Table.image(table, decoded);
}

/** Decode a logged key's values in key order through the key columns. */
function decodeKey<Definition extends Table>(
    table: Definition,
    key: readonly unknown[],
    dialect: Dialect,
): Key<Definition> {
    const decoded: Row = Object.fromEntries(
        table[TABLE].key.map((property, index) => {
            const value = key[index];
            if (value === undefined) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `logged key of '${table[TABLE].name}' is invalid: missing '${property}'`,
                );
            }

            return [property, table[TABLE].column(property).definition.decode(value, dialect)];
        }),
    );

    return mapValues<Row, Key<Definition>>(decoded, (value) => value);
}

/** Read the sequenced entries of a page, leaving out the bounds row of an empty page. */
function presentEntries(
    rows: readonly Record<string, unknown>[],
    dialect: Dialect,
): SequencedEntry[] {
    // parse each transaction's begin entry once across its changes in the page
    const parsed = new Map<string, LogTransaction | undefined>();

    return rows
        .filter((row) => row["sequence"] !== null)
        .map((row) => {
            // decode the change entry and attach its transaction's begin entry when present
            const entry = LogEntry.readChange(row, dialect);
            const { transaction } = entry;
            let begin: LogTransaction | undefined;
            if (transaction !== null) {
                // reuse the transaction's begin entry once parsed
                if (parsed.has(transaction)) {
                    begin = parsed.get(transaction);
                }
                // parse the begin row once per transaction when present
                else {
                    if (row["begin_sequence"] !== null && row["begin_sequence"] !== undefined) {
                        begin = LogEntry.readTransaction({
                            sequence: row["begin_sequence"],
                            transaction,
                            after: row["after"],
                            caller: row["caller"],
                            request: row["request"],
                        });
                    }
                    parsed.set(transaction, begin);
                }
            }

            return {
                ...entry,
                sequence: LogColumn.integer(row["sequence"]),
                ...(begin === undefined ? {} : { begin }),
            };
        });
}

/** Collect each transaction's begin entry from a page's entries. */
function transactionsOf(entries: readonly SequencedEntry[]): Map<string, LogTransaction> {
    const transactions = new Map<string, LogTransaction>();
    for (const entry of entries) {
        if (
            entry.transaction !== null &&
            entry.begin !== undefined &&
            !transactions.has(entry.transaction)
        ) {
            transactions.set(entry.transaction, entry.begin);
        }
    }

    return transactions;
}

/** Find the table an entry changed, failing for a table the selection does not read. */
function tableOf<Definition extends Table>(
    tables: ReadonlyMap<string, Definition>,
    name: string,
): Definition {
    const table = tables.get(name);
    if (table === undefined) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `log read is invalid: the log changed table '${name}', which the read does not select`,
        );
    }

    return table;
}

/** Take each row's image before its first change, null for an insert. */
function imagesOf(table: Table, changes: readonly Change[]): Map<string, Row | null> {
    const images = new Map<string, Row | null>();
    for (const change of changes) {
        const key = Key.name(table, change.key);
        if (!images.has(key)) {
            images.set(key, Change.before(change));
        }
    }

    return images;
}
