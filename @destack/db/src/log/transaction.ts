import type { SpanContext } from "@destack/telemetry";
import { quote } from "../dialect/quote.ts";
import { placed } from "../sql/index.ts";
import type { Session } from "../database/session.ts";
import { present, schema, Uuid } from "@destack/schema";
import type { DatabaseConnectionState } from "../database/connection.ts";
import { CHANGED_AT_SETTING, COMMIT_TOKEN_SETTING, LOG, LOG_TRANSACTION } from "./schema.ts";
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

/** The first and last sequence a transaction stamped on its log entries. */
interface LogStamp {
    /** The first sequence, absent where SQLite's one writer leaves no gap to check. */
    readonly first: number | undefined;
    /** The last sequence. */
    readonly last: number;
}

/** A transaction's log identity: a SQLite marker, else PostgreSQL's transaction id. */
export class TransactionIdentity {
    /** The session the transaction runs in. */
    readonly #session: Session;
    /** The connection's state: whether it has a log, and the searched tables. */
    readonly #connection: DatabaseConnectionState;
    /** The span the transaction runs in, which a pass its changes wake links to. */
    readonly #span: SpanContext | undefined;
    /** The stamped SQLite marker, absent before the first logged write. */
    #stamped: Promise<string | undefined> | undefined;
    /** The PostgreSQL transaction's stamped time, absent before its first logged write. */
    #timed: Promise<unknown> | undefined;
    /** PostgreSQL's transaction identifier, read once per transaction. */
    #id: Promise<string> | undefined;
    /** The token PostgreSQL's commit notification sends back, while the connection listens. */
    #token: CommitToken | undefined;
    /** The sequences the closed transaction stamped, absent when it logged nothing. */
    #stamp: Promise<LogStamp | undefined> | undefined;

    /** Prepare the identity of a transaction in a session. */
    constructor(session: Session, connection: DatabaseConnectionState) {
        this.#session = session;
        this.#connection = connection;
        this.#span = connection.transactionSpans.current();
    }

    /** Read the identity, stamping it as PostgreSQL's `pg_current_xact_id` assigns it. */
    async id(): Promise<string | undefined> {
        // assign PostgreSQL's id, else stamp the SQLite marker, absent without a log
        if (this.#session.dialect === "postgresql") {
            this.#id ??= this.#assigned();

            return await this.#id;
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

    /** Forget a stamp that a rolled back savepoint undid. */
    unstamp(): void {
        this.abandon();
        this.#stamped = undefined;
        this.#timed = undefined;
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
        // surface a failed PostgreSQL time, and stamp in statement order ahead of the commit
        if (this.#session.dialect === "postgresql") {
            await this.#timed;
            const token = this.#token;
            if (token !== undefined) {
                const stamp = this.#session
                    .values(
                        `SELECT first, last FROM ${placed(`${LOG}_stamp`, this.#connection)}()`,
                        [],
                    )
                    .then(([row]) =>
                        row === undefined
                            ? undefined
                            : { first: LogColumn.integer(row[0]), last: LogColumn.integer(row[1]) },
                    );
                stamp.catch(() => undefined);
                token.isLogged = stamp.then((stamped) => stamped !== undefined);
                token.isLogged.catch(() => undefined);
                this.#stamp = stamp;
            }

            return;
        }

        // leave a transaction that logged nothing
        if ((await this.#stamped) === undefined) {
            return;
        }

        // update the full-text rows of the written tables with a full-text index, then clear the marker
        const indexed = new Map(
            [...this.#connection.fullText].filter(([name]) => written.has(name)),
        );
        await FullTextIndex.update(this.#session, indexed, this.#connection.namespace);
        const { namespace } = this.#connection;
        const marker = quote(relation(LOG_TRANSACTION, namespace));
        const log = quote(relation(LOG, namespace));
        const [cleared] = await this.#session.all(
            `DELETE FROM ${marker} WHERE slot = 1 RETURNING (SELECT max(sequence) FROM ${log}) AS sequence`,
            [],
        );
        const last = LogColumn.nullableInteger(
            present(cleared, "the transaction marker")["sequence"],
        );
        this.#stamp = Promise.resolve(last === null ? undefined : { first: undefined, last });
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
            timed = this.#session.values(
                "SELECT pg_current_xact_id()::TEXT, set_config($1, $2, true)",
                [CHANGED_AT_SETTING, time],
            );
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
                "SELECT pg_current_xact_id()::TEXT, set_config($1, $2, true), set_config($3, $4, true)",
                [CHANGED_AT_SETTING, time, COMMIT_TOKEN_SETTING, value],
            );
        }

        // keep the span the transaction runs in under the id PostgreSQL assigned
        const { transactionSpans } = this.#connection;
        const kept = timed.then(([row]) =>
            transactionSpans.add(schema.string().parse(row?.[0]), this.#span),
        );

        // surface a failure at the close
        kept.catch(() => undefined);

        return kept;
    }

    /** Read PostgreSQL's transaction id, assigning it. */
    async #assigned(): Promise<string> {
        const [row] = await this.#session.all("SELECT pg_current_xact_id()::TEXT AS id", []);

        return schema.string().parse(row?.["id"]);
    }

    /** Write the SQLite marker the change triggers stamp each entry with, once the log exists. */
    async #mark(): Promise<string | undefined> {
        // look for the log once per connection
        const connection = this.#connection;
        if (connection.logging === "unknown") {
            const found = await this.#session.values(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",
                [relation(LOG_TRANSACTION, connection.namespace)],
            );
            connection.logging = found.length > 0 ? "logged" : "unlogged";
        }
        if (connection.logging === "unlogged") {
            return undefined;
        }

        // write the marker
        const marker = quote(relation(LOG_TRANSACTION, connection.namespace));
        const id = Uuid.v7(connection.environment);
        await this.#session.run(`INSERT INTO ${marker} (slot, id, changed_at) VALUES (1, ?, ?)`, [
            id,
            connection.clock.now(),
        ]);
        connection.transactionSpans.add(id, this.#span);

        return id;
    }
}
