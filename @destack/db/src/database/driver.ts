import type { TransactionState } from "./transaction.ts";
import type { DatabaseConnectionState, Logging, WriteOperation } from "./connection.ts";
import { classifyError, DatabaseError } from "../error/error.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { DriverStatement } from "../sql/index.ts";
import { SqliteSession, type Session } from "./session.ts";
import { SpanPath, STATEMENT_SHAPES_ATTRIBUTE, StatementShape } from "@destack/environment";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { type Context, createContextKey } from "@destack/telemetry";
import { LOG_TABLES } from "../log/schema.ts";

/** The milliseconds in a second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The operations that change rows. */
const WRITE_OPERATIONS: ReadonlySet<string> = new Set(["INSERT", "UPDATE", "DELETE"]);

/** The span total counting the statements that change rows. */
const WRITES = "db.client.operation.write.count";

/** The span total of the statements' time, their SQLite or PostgreSQL time. */
const DURATION = "db.client.operation.duration";

/** The span total of a transaction's time between its statements, its idle time. */
const IDLE = "destack.transaction.idle_time";

/** The statement that lists the tables with TEMP triggers. */
const TEMPORARY_TRIGGERS: DriverStatement = {
    text: "SELECT DISTINCT tbl_name FROM sqlite_temp_schema WHERE type = 'trigger'",
    parameters: [],
    tables: [],
    isRead: true,
    operation: "SELECT",
};

/**
 * The seconds past which a statement gets a span of its own, as a slow query log's threshold.
 *
 * A SQLite point read takes about 15 microseconds and a local PostgreSQL round trip 1 to 3 ms.
 * Ten milliseconds keeps genuinely slow statements without flooding debug logs on PostgreSQL.
 */
const SLOW_STATEMENT_SECONDS = 0.01;

/** The context key of a transaction's statement time, apart from concurrent work on its span. */
const STATEMENT_TIME = createContextKey("destack.transaction.statement_time");

/** The statement verbs, as OpenTelemetry's `db.operation.name`. */
const OPERATIONS: ReadonlySet<string> = new Set([
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "WITH",
    "PRAGMA",
    "CREATE",
    "DROP",
    "SCRIPT",
    "TRANSACTION",
]);

/** The tables a plain write passes. */
const UNSCRIPTED: ReadonlySet<string> = new Set();

/** A session running measured statements. */
export class DatabaseDriver {
    /** The session running statements. */
    readonly session: Session;
    /** The shared connection lifecycle. */
    readonly state: DatabaseConnectionState;
    /** The active transaction's state. */
    readonly transaction: TransactionState | undefined;
    /** The SQL names of the tables the driver's reads touch, absent when unrecorded. */
    readonly reads: Set<string> | undefined;

    /** Create the driver. */
    constructor(
        session: Session,
        state: DatabaseConnectionState,
        transaction?: TransactionState,
        reads?: Set<string>,
    ) {
        // keep the session, the connection's state, the transaction and the recorded reads
        this.session = session;
        this.state = state;
        this.transaction = transaction;
        this.reads = reads;
    }

    /** Who writes in the driver's transaction: a replica copying rows, or the database's home. */
    get writer(): "home" | "replica" {
        return this.transaction?.replicaMark === undefined ? "home" : "replica";
    }

    /** The SQL dialect. */
    get dialect(): Dialect {
        return this.session.dialect;
    }

    /** Submit work through the transaction or connection, run in the session's turn. */
    run<Value>(
        operation: (session: Session) => PromiseLike<Value>,
        statement: DriverStatement,
    ): Promise<Value> {
        // measure the statement once its turn starts, binding context only when crossing a queue or context
        const { context } = this.state.environment.telemetry;
        const active = context.active();
        const target = this.#context(active);
        const invoke = (session: Session) =>
            this.#measure(statement, () => operation(session), session);
        const measured =
            this.transaction !== undefined && target === active
                ? invoke
                : context.bind(target, invoke);
        const reported = () => this.session.turn(measured);

        return this.transaction ? this.transaction.run(reported) : this.state.run(reported);
    }

    /** Read the context a statement measures in, its transaction's unless nested within it. */
    #context(active: Context): Context {
        const opened = this.transaction?.context;

        return opened === undefined || SpanPath.isWithin(active, opened) ? active : opened;
    }

    /** Run a statement measured on its owner's span, a transaction outside any on its own. */
    #measure<Value>(
        statement: DriverStatement,
        run: () => PromiseLike<Value>,
        session?: Session,
    ): Promise<Value> {
        // reuse the connection's cached attributes for this operation and table
        const { state } = this;
        const operation = OPERATIONS.has(statement.operation) ? statement.operation : undefined;
        const table = statement.tables[0];
        const isDeclared =
            table !== undefined && (state.declared.has(table) || LOG_TABLES.includes(table));
        const attributes = state.statementAttributes(operation, isDeclared ? table : undefined);

        // measure the run, adding it to the totals of the spans running as it starts
        const { context } = state.environment.telemetry;
        let rows = 0;
        const isTransaction = operation === "TRANSACTION";
        const { clock } = state.environment;
        const started = clock.now();
        const measured = () => {
            // count a transaction's statements in its own context, and bind a SQLite statement's work directly
            const entered = context.active();
            const isSpanned = SpanPath.of(entered) !== undefined;
            const counted = isTransaction ? new StatementTime() : undefined;
            const statements =
                !isTransaction && session instanceof SqliteSession
                    ? session.client.statements
                    : undefined;
            const work = statements === undefined ? undefined : new StatementWork();
            const execute = async (): Promise<Value> => {
                // run and time the statement directly without an extra measure wrapper
                const startedMonotonic = state.environment.telemetry.monotonic.now();
                const previous = statements?.work;
                if (statements !== undefined) {
                    statements.work = work;
                }
                let failure: unknown;
                try {
                    const value = await run();
                    rows = isTransaction
                        ? 0
                        : Array.isArray(value)
                          ? value.length
                          : typeof value === "number"
                            ? value
                            : 0;

                    return value;
                } catch (error) {
                    const classified = classifyError(error, state.declared);
                    failure = classified;
                    throw classified;
                } finally {
                    if (statements !== undefined) {
                        statements.work = previous;
                    }
                    const seconds =
                        (state.environment.telemetry.monotonic.now() - startedMonotonic) /
                        MILLISECONDS_PER_SECOND;
                    state.durations.record(
                        seconds,
                        failure === undefined
                            ? attributes
                            : { ...attributes, "error.type": Failure.of(failure).code },
                    );

                    // split a transaction's time into its statements' and the time between them
                    StatementTime.of(entered)?.add(seconds);

                    // add the run to the running spans' totals when inside a span
                    if (isSpanned) {
                        SpanPath.add(entered, {
                            "db.client.operation.count": 1,
                            [WRITES]: WRITE_OPERATIONS.has(statement.operation) ? 1 : 0,
                            [counted !== undefined ? IDLE : DURATION]:
                                counted !== undefined ? seconds - counted.seconds : seconds,
                            "db.response.returned_rows": rows,
                        });
                        if (!isTransaction) {
                            SpanPath.count(
                                entered,
                                STATEMENT_SHAPES_ATTRIBUTE,
                                StatementShape.key(attributes),
                            );
                        }
                    }
                    if (rows > 0) {
                        state.rows.add(rows, attributes);
                    }

                    // record the engine work of a statement its engine reports: its execution, and each prepare
                    if (work !== undefined && work.isExecuted) {
                        state.executions.record(
                            work.execution / MILLISECONDS_PER_SECOND,
                            attributes,
                        );
                        for (const prepare of work.prepares) {
                            state.prepares.record(prepare / MILLISECONDS_PER_SECOND, attributes);
                        }
                    }

                    // span a slow statement over its time, showing its text except for scripts
                    if (!isTransaction && seconds >= SLOW_STATEMENT_SECONDS) {
                        const spanned =
                            statement.operation === "SCRIPT"
                                ? attributes
                                : { ...attributes, "db.query.text": statement.text };
                        state.scope.span.record(operation ?? "QUERY", spanned, {
                            start: started,
                            end: clock.now(),
                            elapsed: seconds * MILLISECONDS_PER_SECOND,
                        });
                    }
                }
            };

            return counted !== undefined
                ? context.with(entered.setValue(STATEMENT_TIME, counted), execute)
                : execute();
        };

        // run a transaction outside any span in a client span of its own, and a statement on its span's totals
        const isRunning = SpanPath.of(context.active()) !== undefined;

        return isTransaction && !isRunning
            ? state.scope.span(operation ?? "QUERY", attributes, measured, {
                  kind: "client",
                  duration: false,
              })
            : measured();
    }

    /** Submit a statement writing its tables. */
    write<Value>(
        operation: (session: Session) => Promise<Value>,
        statement: DriverStatement,
        changed: (value: Value) => number,
    ): Promise<Value> {
        // cascade the written tables, every table for unknown ones
        const { tables } = statement;
        const written =
            tables.length === 0
                ? new Set(this.state.declared.keys())
                : this.state.cascade(tables, writeOperation(statement));

        // stamp a write that may log, of tables with triggers or of unknown tables
        const logged = this.state.logged(written);
        let logging: Logging = logged.length > 0 ? "logged" : "unlogged";

        // read a write of unknown tables as unknown
        if (tables.length === 0) {
            logging = "unknown";
        }

        return this.commit(
            (session) => this.#identified(operation, logging, logged, session),
            written,
            UNSCRIPTED,
            statement,
            async () => undefined,
            changed,
        );
    }

    /** Run self-committing work, then announce its tables and last sequence. */
    async commit<Value>(
        operation: (session: Session) => Promise<Value>,
        tables: ReadonlySet<string>,
        scripted: ReadonlySet<string>,
        statement: DriverStatement,
        sequence: () => Promise<number | undefined> = async () => undefined,
        changed: (value: Value) => number = () => 1,
    ): Promise<Value> {
        // create the missing lazy SQLite log triggers first
        const { triggerLog } = this.state;
        const activeLog =
            triggerLog === undefined || triggerLog.isComplete ? undefined : triggerLog;
        const candidates =
            activeLog === undefined
                ? undefined
                : this.state.cascade([...tables, ...scripted], "DELETE");
        const isUnknownTables = tables.size > 0 && statement.tables.length === 0;
        const triggers =
            activeLog === undefined || candidates === undefined || isUnknownTables
                ? []
                : activeLog.create(candidates);
        const run =
            activeLog !== undefined && candidates !== undefined && isUnknownTables
                ? async (session: Session) => {
                      // filter to tables present in sqlite_schema when raw SQL targets unknown tables
                      const rows = await session.values(
                          "SELECT name FROM sqlite_schema WHERE type = 'table'",
                          [],
                      );
                      const existing = new Set(rows.map(([name]) => schema.string().parse(name)));
                      const created = activeLog.create(candidates, existing);
                      if (created.length > 0) {
                          await session.exec(created.join(";\n"));
                      }

                      return await operation(session);
                  }
                : triggers.length === 0
                  ? operation
                  : async (session: Session) => {
                        await session.exec(triggers.join(";\n"));

                        return await operation(session);
                    };

        // record the tables in the enclosing transaction
        const transaction = this.transaction;
        if (transaction !== undefined) {
            const mark = transaction.replicaMark;
            if (mark !== undefined && this.#isDerived([...tables, ...scripted], statement)) {
                await mark.mark();
            }
            const result = await this.run(run, statement);
            for (const table of changed(result) > 0 ? tables : []) {
                transaction.written.add(table);
            }
            for (const table of scripted) {
                transaction.scripted.add(table);
            }

            return result;
        }

        // commit
        const result = await this.run(run, statement);

        // keep the triggers that exist
        if (triggerLog?.isUnchecked === true) {
            const rows = await this.values(TEMPORARY_TRIGGERS);
            triggerLog.check(new Set(rows.map(([table]) => schema.string().parse(table))));
        }

        // announce a commit that changed rows or wrote the log
        const logged = await sequence();
        if ((tables.size > 0 && changed(result) > 0) || logged !== undefined) {
            this.state.commits.notify(tables, scripted, logged);
        }

        return result;
    }

    /** Read every row of a bound statement as an array of values. */
    values(statement: DriverStatement): Promise<unknown[][]> {
        this.#record(statement);

        return this.#query(statement, (session) =>
            session.values(statement.text, statement.parameters),
        );
    }

    /** Read every row of a bound statement by column name. */
    all(statement: DriverStatement): Promise<Record<string, unknown>[]> {
        this.#record(statement);

        return this.#query(statement, (session) =>
            session.all(statement.text, statement.parameters),
        );
    }

    /** Record the tables a read touches, every declared table for unknown ones. */
    #record(statement: DriverStatement): void {
        // record nothing on an unrecorded driver
        const { reads } = this;
        if (reads === undefined) {
            return;
        }

        // add each table the statement names, or every declared one
        const tables =
            statement.tables.length === 0 ? this.state.declared.keys() : statement.tables;
        for (const table of tables) {
            reads.add(table);
        }
    }

    /** Run a bound statement for its effect. */
    async execute(statement: DriverStatement): Promise<void> {
        // run a read
        this.transaction?.assertActive();
        const run = (session: Session) =>
            failing(statement, session.run(statement.text, statement.parameters), this.state);
        if (statement.isRead) {
            this.#record(statement);
            await this.run(run, statement);

            return;
        }

        // run a write
        await this.write(run, statement, (count) => count);
    }

    /** Run a statement returning rows. */
    #query<Value extends readonly unknown[]>(
        statement: DriverStatement,
        query: (session: Session) => Promise<Value>,
    ): Promise<Value> {
        this.transaction?.assertActive();

        // read, or announce every write
        return statement.isRead
            ? this.run((session) => failing(statement, query(session), this.state), statement)
            : this.write(
                  (session) => failing(statement, query(session), this.state),
                  statement,
                  () => 1,
              );
    }

    /** Decide whether a write fires derivations. */
    #isDerived(tables: readonly string[], statement: DriverStatement): boolean {
        const { dependent, declared, unlogged } = this.state;
        const isDeleting = writeOperation(statement) === "DELETE";

        return tables.some(
            (table) =>
                (isDeleting && dependent.has(table)) ||
                (!declared.has(table) && !unlogged.has(table)),
        );
    }

    /** Run a stamped write in a session's turn, refusing a logged write outside a transaction. */
    async #identified<Value>(
        operation: (session: Session) => Promise<Value>,
        logging: Logging,
        logged: readonly string[],
        session: Session,
    ): Promise<Value> {
        // stamp a logging write in its transaction
        if (this.transaction !== undefined && logging !== "unlogged") {
            await this.transaction.identity.stamp();

            return await operation(session);
        }
        // refuse a known logged write outside a transaction
        else if (this.transaction === undefined && logging === "logged") {
            throw DatabaseError.of(
                "TRANSACTION_BROKEN",
                `a logged write of '${logged.join(", ")}' runs outside a transaction: run it in a transaction`,
            );
        }
        // run any other write as it is
        else {
            return await operation(session);
        }
    }
}

/** The time a transaction's statements took so far, which its idle time excludes. */
class StatementTime {
    /** The statements' seconds. */
    seconds = 0;

    /** Read the statement time a context's transaction counts, absent outside a transaction. */
    static of(context: Context): StatementTime | undefined {
        const value = context.getValue(STATEMENT_TIME);

        return value instanceof StatementTime ? value : undefined;
    }

    /** Add a statement's seconds. */
    add(seconds: number): void {
        this.seconds += seconds;
    }
}

/** The host milliseconds one statement spent in its engine: its prepares and its execution. */
export class StatementWork {
    /** The milliseconds preparing it, at most once per connection and text. */
    prepares: number[] = [];
    /** Whether the engine reported executing it, which only SQLite engines do. */
    isExecuted = false;
    /** The milliseconds executing it. */
    execution = 0;

    /** Add a prepare's milliseconds. */
    prepare(milliseconds: number): void {
        this.prepares.push(milliseconds);
    }

    /** Add an execution's milliseconds. */
    execute(milliseconds: number): void {
        this.isExecuted = true;
        this.execution += milliseconds;
    }
}

/** Report a driver failure with its statement. */
async function failing<Value>(
    statement: DriverStatement,
    pending: Promise<Value>,
    state: DatabaseConnectionState,
): Promise<Value> {
    try {
        return await pending;
    } catch (error) {
        // rethrow a classified failure, else report it with the driver's reason and the statement
        const classified = classifyError(error, state.declared);
        if (DatabaseError.is(classified)) {
            throw classified;
        }

        throw DatabaseError.of(
            "QUERY_BROKEN",
            `query failed on '${state.name}' with '${Failure.message(error)}': '${statement.text}'`,
            { cause: error },
        );
    }
}

/** Read a statement's write operation, a delete for any other. */
function writeOperation(statement: DriverStatement): WriteOperation {
    const { operation } = statement;

    return operation === "INSERT" || operation === "UPDATE" ? operation : "DELETE";
}
