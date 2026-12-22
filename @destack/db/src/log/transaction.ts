import type { SpanContext } from "@destack/telemetry";
import { quote } from "../dialect/quote.ts";
import { placed } from "../sql/index.ts";
import type { Session } from "../database/session.ts";
import { type JsonObject, type JsonValue, Uuid } from "@destack/schema";
import type { DatabaseConnectionState } from "../database/connection.ts";
import { LOG, LOG_START } from "./schema.ts";
import type { LogReplay, Watermark } from "./position.ts";
import { relation } from "../table/namespace.ts";
import { LogColumn } from "./position.ts";
import { FullTextIndex } from "../search/fulltext.ts";

/** The token a PostgreSQL commit notification sends back to its writer. */
interface CommitToken {
    /** The token. */
    readonly value: string;
    /** Settles once the token reached the writer's connection. */
    readonly delivered: Promise<void>;
    /** Whether the transaction wrote log rows, which makes its commit notify. */
    isLogged: Promise<boolean>;
}

/** A transaction's writer and watermarks. */
interface Attribution {
    /** The actor as JSON text or null. */
    readonly actor: string | null;
    /** The watermarks as JSON text. */
    readonly after: string;
}

/** An encoded change entry of a log-only table. */
export interface StagedChange {
    /** The table's SQL name. */
    readonly table: string;
    /** The encoded primary key in key order. */
    readonly key: readonly JsonValue[];
    /** Insert or update. */
    readonly operation: "insert" | "update";
    /** The encoded row by column name. */
    readonly row: JsonObject;
    /** The prior values an update changed or null for an insert. */
    readonly previous: JsonObject | null;
    /** The row's scope. */
    readonly scope: string;
    /** How long the log keeps the entry. */
    readonly retention: string;
}

/** The first and last sequence a transaction stamped on its log entries. */
interface LogStamp {
    /** The first sequence, absent where SQLite's one writer leaves no gap to check. */
    readonly first: number | undefined;
    /** The last sequence. */
    readonly last: number;
}

/** A transaction's log identity. */
export class TransactionIdentity {
    /** The session the transaction runs in. */
    readonly #session: Session;
    /** The connection's state: whether it has a log, and the searched tables. */
    readonly #connection: DatabaseConnectionState;
    /** The span the transaction runs in, which a pass its changes wake links to. */
    readonly #span: SpanContext | undefined;
    /** The id of SQLite's begin entry. */
    #stamped: Promise<string | undefined> | undefined;
    /** The PostgreSQL transaction's stamped time, absent before its first logged write. */
    #changedAt: number | undefined;
    /** The token PostgreSQL's commit notification sends back, while the connection listens. */
    #token: CommitToken | undefined;
    /** The sequences the closed transaction stamped, absent when it logged nothing. */
    #stamp: Promise<LogStamp | undefined> | undefined;
    /** Earlier tokens stamped inside a shared PostgreSQL group-commit transaction. */
    readonly #flushedTokens: CommitToken[] = [];
    /** Earlier stamps issued inside a shared PostgreSQL group-commit transaction. */
    readonly #flushedStamps: Promise<LogStamp | undefined>[] = [];
    /** Buffered change entries of log-only tables, flushed ahead of table writes or at close. */
    readonly #staged: StagedChange[] = [];
    /** The transaction's writer and watermarks. */
    #attribution: Attribution | undefined;
    /** The results of the request the transaction runs. */
    #replay: LogReplay | undefined;

    /** Prepare the identity of a transaction in a session. */
    constructor(session: Session, connection: DatabaseConnectionState) {
        this.#session = session;
        this.#connection = connection;
        this.#span = connection.transactionSpans.current();
    }

    /** Read SQLite's identity and stamp it. */
    async id(): Promise<string | undefined> {
        // leave PostgreSQL's open transaction unnumbered
        if (this.#session.dialect === "postgresql") {
            return undefined;
        }
        await this.stamp();

        return await this.#stamped;
    }

    /** Whether the transaction is stamped: its SQLite marker or its PostgreSQL time. */
    get isStamped(): boolean {
        return this.#stamped !== undefined || this.#changedAt !== undefined;
    }

    /** The PostgreSQL transaction's stamped time, absent before its first logged write. */
    get changedAt(): number | undefined {
        return this.#changedAt;
    }

    /** The number of buffered log-only changes, for savepoint rollback. */
    get stagedCount(): number {
        return this.#staged.length;
    }

    /** Stamp the transaction's time, and a SQLite marker, once ahead of its first logged write. */
    stamp(): Promise<unknown> | undefined {
        // stamp PostgreSQL's time and token in memory, flushing any buffered appends ahead of a table write
        if (this.#session.dialect === "postgresql") {
            this.#stampPostgres();

            return this.#staged.length > 0 ? this.flush() : undefined;
        }

        // submit the marker in statement order, waiting only while finding the log or flushing buffered appends
        const isLogged = this.#connection.logging === "logged";
        this.#stampSqlite();
        if (this.#staged.length > 0) {
            return this.flush();
        }

        return isLogged ? undefined : this.#stamped;
    }

    /** Record the transaction's writer and watermarks once. */
    attribute(actor: JsonValue | null, after: readonly Watermark[]): void {
        this.#attribution ??= {
            actor: actor === null ? null : JSON.stringify(actor),
            after: JSON.stringify(after),
        };
    }

    /** Record a request's results on the begin entry. */
    record(replay: LogReplay): void {
        // refuse a second request
        const recorded = this.#replay;
        if (
            recorded !== undefined &&
            (recorded.caller !== replay.caller || recorded.request !== replay.request)
        ) {
            throw new TypeError("cannot record two requests in one transaction");
        }

        // append the results and stamp the transaction
        this.#replay = {
            ...replay,
            results: [...(recorded?.results ?? []), ...replay.results],
            steps: [...(recorded?.steps ?? []), ...replay.steps],
            isSecret: recorded?.isSecret === true || replay.isSecret === true,
        };
        this.stamp()?.catch(reportError);
    }

    /** The results the transaction records so far. */
    get replay(): LogReplay | undefined {
        return this.#replay;
    }

    /** Restore the results and buffered changes recorded before a rolled back savepoint. */
    restore(replay: LogReplay | undefined, staged: number): void {
        this.#replay = replay;
        if (this.#staged.length > staged) {
            this.#staged.length = staged;
        }
    }

    /** Buffer change entries of log-only tables, flushed ahead of table writes or at close. */
    async append(changes: readonly StagedChange[]): Promise<void> {
        if (changes.length === 0) {
            return;
        }

        // stamp PostgreSQL in memory and buffer until flush or close
        if (this.#session.dialect === "postgresql") {
            this.#stampPostgres();
            this.#staged.push(...changes);

            return;
        }

        // stamp SQLite and refuse an unlogged database before buffering
        if (this.#connection.logging === "unlogged") {
            throw new TypeError("cannot append changes to a database without a log");
        } else if (this.#connection.logging === "unknown") {
            const transaction = await this.id();
            if (transaction === undefined) {
                throw new TypeError("cannot append changes to a database without a log");
            }
        } else {
            this.#stampSqlite();
        }
        this.#staged.push(...changes);
    }

    /** Flush buffered log-only changes into the database stage or log. */
    async flush(): Promise<void> {
        if (this.#staged.length === 0) {
            return;
        }
        const changes = this.#staged.splice(0);

        // stage PostgreSQL's entries ahead of subsequent table writes or transaction reads
        if (this.#session.dialect === "postgresql") {
            await this.#session.run(
                `SELECT ${placed(`${LOG}_insert`, this.#connection)}($1::JSONB)`,
                [JSON.stringify(changes)],
            );

            return;
        }

        // append SQLite's entries past its begin entry
        const transaction = await this.id();
        if (transaction === undefined) {
            throw new TypeError("cannot append changes to a database without a log");
        }
        const log = quote(relation(LOG, this.#connection.namespace));
        await this.#session.run(
            `INSERT INTO ${log} ("transaction", kind, "table", key, operation, "row", previous, scope, retention, changed_at)
                SELECT started."transaction", 'change', change.value ->> '$.table', json_extract(change.value, '$.key'),
                    change.value ->> '$.operation', json_extract(change.value, '$.row'), json_extract(change.value, '$.previous'),
                    change.value ->> '$.scope', change.value ->> '$.retention', started.changed_at
                FROM json_each(?) AS change, ${log} AS started
                WHERE started.sequence = ?
                ORDER BY change.key`,
            [JSON.stringify(changes), Number(transaction)],
        );
    }

    /** Forget a stamp that a rolled back savepoint undid. */
    unstamp(): void {
        // clear the pending stamp, time and buffered appends
        this.abandon();
        this.#stamped = undefined;
        this.#changedAt = undefined;
        this.#staged.length = 0;
    }

    /** Count a committed transaction's token in flight on the clock until it is delivered. */
    commit(): void {
        // wait for every token of a transaction that logged, and forget ones that logged nothing
        const tokens =
            this.#token === undefined
                ? this.#flushedTokens.splice(0)
                : [...this.#flushedTokens.splice(0), this.#token];
        if (tokens.length === 0) {
            return;
        }
        const { commits } = this.#connection;
        for (const token of tokens) {
            const delivered = token.isLogged.then(
                (isLogged) => (isLogged ? token.delivered : commits.forget(token.value)),
                () => commits.forget(token.value),
            );
            void this.#connection.environment.scheduler
                .waitUntil(delivered)
                .catch(() => commits.forget(token.value));
        }
    }

    /** Stop waiting for the token of a transaction that rolled back. */
    abandon(): void {
        for (const token of this.#flushedTokens.splice(0)) {
            this.#connection.commits.forget(token.value);
        }
        if (this.#token !== undefined) {
            this.#connection.commits.forget(this.#token.value);
            this.#token = undefined;
        }
    }

    /** Stamp the current logical commit inside a shared PostgreSQL group-commit transaction. */
    async flushGroup(): Promise<void> {
        if (this.#session.dialect !== "postgresql" || this.#changedAt === undefined) {
            return;
        }
        await this.close(new Set());
        if (this.#token !== undefined) {
            this.#flushedTokens.push(this.#token);
        }
        if (this.#stamp !== undefined) {
            this.#flushedStamps.push(this.#stamp);
        }
        this.#changedAt = undefined;
        this.#token = undefined;
        this.#stamp = undefined;
        this.#attribution = undefined;
        this.#replay = undefined;
        this.#staged.length = 0;
    }

    /** Update written searched tables' full text, then stamp the transaction's log entries. */
    async close(written: ReadonlySet<string>): Promise<void> {
        // stamp a PostgreSQL commit in statement order, passing time, token and buffered appends directly
        if (this.#session.dialect === "postgresql") {
            if (this.#changedAt === undefined) {
                return;
            }
            const token = this.#token;
            const attribution = this.#attribution;
            const appended =
                this.#staged.length === 0 ? null : JSON.stringify(this.#staged.splice(0));
            const stamp = this.#session
                .values(
                    `SELECT first, last FROM ${placed(`${LOG}_stamp`, this.#connection)}($1::JSONB, $2::JSONB, $3, $4, $5::JSONB, $6::JSONB, $7::BIGINT, $8, $9::JSONB)`,
                    [
                        attribution?.actor ?? null,
                        attribution?.after ?? null,
                        ...this.#recorded(),
                        this.#changedAt,
                        token?.value ?? null,
                        appended,
                    ],
                )
                .then(([row]) =>
                    row === undefined
                        ? undefined
                        : { first: LogColumn.integer(row[0]), last: LogColumn.integer(row[1]) },
                );
            stamp.catch(() => undefined);

            // tag the transaction's span with its begin entry's id
            const { transactionSpans } = this.#connection;
            void stamp.then(
                (stamped) =>
                    stamped === undefined
                        ? undefined
                        : transactionSpans.add(String(stamped.first), this.#span),
                () => undefined,
            );

            // tell the token whether the commit logged
            if (token !== undefined) {
                token.isLogged = stamp.then((stamped) => stamped !== undefined);
                token.isLogged.catch(() => undefined);
            }
            this.#stamp = stamp;

            return;
        }

        // leave a transaction that logged nothing
        const transaction = await this.#stamped;
        if (transaction === undefined && this.#replay !== undefined) {
            throw new TypeError("cannot record results in a database without a log");
        } else if (transaction === undefined) {
            return;
        }

        // flush any buffered log-only appends before updating full-text indexes and committing
        await this.flush();

        // update the full-text rows of the written tables with a full-text index
        const indexed = new Map(
            [...this.#connection.fullText].filter(([name]) => written.has(name)),
        );
        await FullTextIndex.update(
            this.#session,
            indexed,
            Number(transaction),
            this.#connection.namespace,
        );

        // record the attribution and the request's results on the begin entry
        const log = quote(relation(LOG, this.#connection.namespace));
        const attribution = this.#attribution;
        if (attribution !== undefined || this.#replay !== undefined) {
            await this.#session.run(
                `UPDATE ${log} SET actor = ?, after = ?, caller = ?, request = ?, results = ?, steps = ? WHERE sequence = ?`,
                [
                    attribution?.actor ?? null,
                    attribution?.after ?? null,
                    ...this.#recorded(),
                    Number(transaction),
                ],
            );
        }

        // append the commit entry or remove a bare begin
        const [committed] = await this.#session.values(
            `INSERT INTO ${log} ("transaction", kind, changed_at)
                SELECT started."transaction", 'commit', started.changed_at
                FROM ${log} AS started
                WHERE started.sequence = ? AND (started.results IS NOT NULL OR started.sequence < (SELECT max(sequence) FROM ${log}))
                RETURNING sequence`,
            [Number(transaction)],
        );
        if (committed === undefined) {
            await this.#session.run(`DELETE FROM ${log} WHERE sequence = ?`, [Number(transaction)]);
            this.#stamp = Promise.resolve(undefined);

            return;
        }
        this.#stamp = Promise.resolve({ first: undefined, last: LogColumn.integer(committed[0]) });
    }

    /** Read the error the closing stamp failed with. */
    async failure(): Promise<unknown> {
        const stamps =
            this.#stamp === undefined ? this.#flushedStamps : [...this.#flushedStamps, this.#stamp];
        for (const stamp of stamps) {
            const error = await stamp.then(
                () => undefined,
                (reason: unknown) => reason,
            );
            if (error !== undefined) {
                return error;
            }
        }

        return undefined;
    }

    /** Encode the recorded request as the begin entry's columns. */
    #recorded(): [string | null, string | null, string | null, string | null] {
        // encrypt the values of a request with a secret
        const replay = this.#replay;
        const { cipher } = this.#connection;
        const encode = (value: readonly JsonValue[], name: string) =>
            replay?.isSecret === true
                ? LogColumn.encrypt(value, name, cipher)
                : JSON.stringify(value);

        return replay === undefined
            ? [null, null, null, null]
            : [
                  replay.caller,
                  replay.request,
                  encode(replay.results, "results"),
                  encode(replay.steps, "steps"),
              ];
    }

    /** Read a committed transaction's last sequence once the watch knows every earlier commit. */
    async sequence(): Promise<number | undefined> {
        if (this.#flushedStamps.length > 0) {
            await Promise.all(this.#flushedStamps);
        }
        const stamp = await (this.#stamp ?? this.#flushedStamps.at(-1));

        return stamp === undefined
            ? undefined
            : this.#connection.commits.follow(stamp.first, stamp.last, this.#token?.value);
    }

    /** Stamp PostgreSQL's time and commit notification token in memory once per transaction. */
    #stampPostgres(): void {
        if (this.#changedAt !== undefined) {
            return;
        }
        this.#changedAt = this.#connection.clock.now();
        const { commits } = this.#connection;
        if (commits.isShared) {
            const value = Uuid.v4(this.#connection.environment.random);
            this.#token = {
                value,
                delivered: commits.expect(value),
                isLogged: Promise.resolve(false),
            };
        }
    }

    /** Submit SQLite's begin marker once per transaction. */
    #stampSqlite(): void {
        if (this.#stamped !== undefined) {
            return;
        }

        // forget a stamp that found no log
        const marking = this.#mark();
        this.#stamped = marking;
        marking.then(
            (id) => {
                if (id === undefined && this.#stamped === marking) {
                    this.#stamped = undefined;
                }
            },
            () => undefined,
        );
    }

    /** Append the SQLite begin entry the change triggers read. */
    async #mark(): Promise<string | undefined> {
        // look for the log once per connection
        const connection = this.#connection;
        if (connection.logging === "unknown") {
            const catalog = connection.log === "session" ? "sqlite_temp_schema" : "sqlite_schema";
            const found = await this.#session.values(
                `SELECT name FROM ${catalog} WHERE type = 'table' AND name = ?`,
                [relation(LOG, connection.namespace)],
            );
            connection.logging = found.length > 0 ? "logged" : "unlogged";
        }
        if (connection.logging === "unlogged") {
            return undefined;
        }

        // append the begin entry past every earlier entry
        const log = quote(relation(LOG, connection.namespace));
        const start = quote(relation(LOG_START, connection.namespace));
        const [row] = await this.#session.values(
            `INSERT INTO ${log} (sequence, "transaction", kind, changed_at)
                SELECT next.sequence, CAST(next.sequence AS TEXT), 'begin', ?
                FROM (SELECT max(
                    COALESCE((SELECT max(sequence) FROM ${log}), 0),
                    COALESCE((SELECT max(sequence) FROM ${start}), 0)
                ) + 1 AS sequence) AS next
                RETURNING "transaction"`,
            [connection.clock.now()],
        );
        const id = LogColumn.text(row?.[0]);
        connection.transactionSpans.add(id, this.#span);

        return id;
    }
}
