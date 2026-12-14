import type { SpanContext } from "@destack/telemetry";
import { quote } from "../dialect/quote.ts";
import { placed } from "../sql/index.ts";
import type { Session } from "../database/session.ts";
import { type JsonObject, type JsonValue, Uuid } from "@destack/schema";
import type { DatabaseConnectionState } from "../database/connection.ts";
import { CHANGED_AT_SETTING, COMMIT_TOKEN_SETTING, LOG, LOG_START } from "./schema.ts";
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
    #timed: Promise<unknown> | undefined;
    /** The token PostgreSQL's commit notification sends back, while the connection listens. */
    #token: CommitToken | undefined;
    /** The sequences the closed transaction stamped, absent when it logged nothing. */
    #stamp: Promise<LogStamp | undefined> | undefined;
    /** Pending pipelined PostgreSQL log-only appends, settled at close. */
    readonly #appends: Promise<unknown>[] = [];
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
        return this.#stamped !== undefined || this.#timed !== undefined;
    }

    /** Stamp the transaction's time, and a SQLite marker, once ahead of its first logged write. */
    stamp(): Promise<unknown> | undefined {
        // submit PostgreSQL's transaction-local time once, in statement order
        if (this.#session.dialect === "postgresql") {
            this.#timed ??= this.#time();

            return undefined;
        }

        // submit the marker in statement order, waiting only while finding the log
        const isLogged = this.#connection.logging === "logged";
        if (this.#stamped === undefined) {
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
        this.#replay = { ...replay, results: [...(recorded?.results ?? []), ...replay.results] };
        this.stamp()?.catch(reportError);
    }

    /** The results the transaction records so far. */
    get replay(): LogReplay | undefined {
        return this.#replay;
    }

    /** Restore the results recorded before a rolled back savepoint. */
    restore(replay: LogReplay | undefined): void {
        this.#replay = replay;
    }

    /** Append change entries of log-only tables. */
    async append(changes: readonly StagedChange[]): Promise<void> {
        // stage PostgreSQL's entries with the trigger entries, pipelined ahead of the closing stamp
        if (this.#session.dialect === "postgresql") {
            this.stamp()?.catch(reportError);
            const appended = this.#session.run(
                `SELECT ${placed(`${LOG}_insert`, this.#connection)}($1::JSONB)`,
                [JSON.stringify(changes)],
            );
            appended.catch(() => undefined);
            this.#appends.push(appended);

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
        // clear the pending stamp, time and pipelined appends
        this.abandon();
        this.#stamped = undefined;
        this.#timed = undefined;
        this.#appends.length = 0;
    }

    /** Count a committed transaction's token in flight on the clock until it is delivered. */
    commit(): void {
        // wait for the token of a transaction that logged, and forget one that logged nothing
        const token = this.#token;
        if (token === undefined) {
            return;
        }
        const { commits } = this.#connection;
        const delivered = token.isLogged.then(
            (isLogged) => (isLogged ? token.delivered : commits.forget(token.value)),
            () => commits.forget(token.value),
        );
        void this.#connection.environment.scheduler
            .waitUntil(delivered)
            .catch(() => commits.forget(token.value));
    }

    /** Stop waiting for the token of a transaction that rolled back. */
    abandon(): void {
        if (this.#token !== undefined) {
            this.#connection.commits.forget(this.#token.value);
            this.#token = undefined;
        }
    }

    /** Update written searched tables' full text, then stamp the transaction's log entries. */
    async close(written: ReadonlySet<string>): Promise<void> {
        // stamp a PostgreSQL commit in statement order
        if (this.#session.dialect === "postgresql") {
            if (this.#timed === undefined) {
                return;
            }
            await this.#timed;
            const token = this.#token;
            const attribution = this.#attribution;
            const stamp = this.#session
                .values(
                    `SELECT first, last FROM ${placed(`${LOG}_stamp`, this.#connection)}($1::JSONB, $2::JSONB, $3, $4, $5::JSONB)`,
                    [attribution?.actor ?? null, attribution?.after ?? null, ...this.#recorded()],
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
            const combined =
                this.#appends.length === 0
                    ? stamp
                    : Promise.all([...this.#appends, stamp]).then(() => stamp);
            combined.catch(() => undefined);
            this.#stamp = combined;

            return;
        }

        // leave a transaction that logged nothing
        const transaction = await this.#stamped;
        if (transaction === undefined && this.#replay !== undefined) {
            throw new TypeError("cannot record results in a database without a log");
        } else if (transaction === undefined) {
            return;
        }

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
                `UPDATE ${log} SET actor = ?, after = ?, caller = ?, request = ?, results = ? WHERE sequence = ?`,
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
        return await this.#stamp?.then(
            () => undefined,
            (error: unknown) => error,
        );
    }

    /** Encode the recorded request as the begin entry's columns. */
    #recorded(): [string | null, string | null, string | null] {
        const replay = this.#replay;

        return replay === undefined
            ? [null, null, null]
            : [replay.caller, replay.request, JSON.stringify(replay.results)];
    }

    /** Read a committed transaction's last sequence once the watch knows every earlier commit. */
    async sequence(): Promise<number | undefined> {
        const stamp = await this.#stamp;

        return stamp === undefined
            ? undefined
            : this.#connection.commits.follow(stamp.first, stamp.last, this.#token?.value);
    }

    /** Set PostgreSQL's transaction-local time, and the token while the connection listens. */
    #time(): Promise<unknown> {
        // set the time alone without a listener to receive the token
        const time = String(this.#connection.clock.now());
        const { commits } = this.#connection;
        let timed: Promise<unknown[][]>;
        if (!commits.isShared) {
            timed = this.#session.values("SELECT set_config($1, $2, true)", [
                CHANGED_AT_SETTING,
                time,
            ]);
        }
        // set the token beside the time, for the stamp trigger's commit notification to send
        else {
            const value = Uuid.v4(this.#connection.environment.random);
            this.#token = {
                value,
                delivered: commits.expect(value),
                isLogged: Promise.resolve(false),
            };
            timed = this.#session.values(
                "SELECT set_config($1, $2, true), set_config($3, $4, true)",
                [CHANGED_AT_SETTING, time, COMMIT_TOKEN_SETTING, value],
            );
        }

        // surface a failure at the close
        timed.catch(() => undefined);

        return timed;
    }

    /** Append the SQLite begin entry the change triggers read. */
    async #mark(): Promise<string | undefined> {
        // look for the log once per connection
        const connection = this.#connection;
        if (connection.logging === "unknown") {
            const found = await this.#session.values(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",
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
