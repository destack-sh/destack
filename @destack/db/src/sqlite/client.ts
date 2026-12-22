import type { DatabaseEnvironment } from "../database/connection.ts";
import { type Environment, type Scheduler, SpanPath } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import { Cache } from "../cache/cache.ts";
import { StatementWork } from "../database/driver.ts";
import { DatabaseError } from "../error/error.ts";
import type { DriverValue } from "../table/column.ts";
import type { SqlLimits } from "../database/session.ts";

/** SQLite's default limits: 32,766 values since 3.32, SQLITE_MAX_COLUMN 2,000. */
export const SQLITE_LIMITS: SqlLimits = { variables: 32_766, columns: 2_000 };

/** The histogram and span total of the time spent waiting for a connection, after OpenTelemetry. */
const WAIT = "db.client.connection.wait_time";

/** The weighted SQL text budget per connection: ~64 KB of SQL (~1-2 MB VDBE bytecode). */
const PREPARED_SQL_BYTES = 65_536;

/** The minimum weight per cached SQL statement, bounding entry count to at most 512. */
const PREPARED_STATEMENT_FLOOR = 128;

/** The largest SQL text kept in the prepared statement cache, in characters. */
const CACHED_SQL_LENGTH = 8_192;

/** How long work waits behind earlier work before failing: 30 s, HikariCP's default. */
const TURN_WAIT_MILLISECONDS = 30_000;

/** The statements of a SQLite connection or one of its transactions. */
export interface SqliteQueryClient {
    /** The limits the engine sets on one statement. */
    readonly limits: SqlLimits;
    /** Whether no other connection can write to this SQLite database (e.g. `:memory:` or DO). */
    readonly isExclusive?: boolean;
    /** How SQLite log triggers install: lazily as TEMP triggers, or persistently. */
    readonly triggers?: "lazy" | "persistent";
    /** The prepared statement cache, when the engine reports statement work directly. */
    readonly statements?: { work: StatementWork | undefined };
    /** Read every row as an array of values, integers exact where the engine stores them. */
    readonly values: (sql: string, parameters: readonly DriverValue[]) => Promise<unknown[][]>;
    /** Read every row by column name. */
    readonly all: (sql: string, parameters: readonly DriverValue[]) => Promise<unknown[]>;
    /** Run a statement for its effect, answering how many rows it changed. */
    readonly run: (sql: string, parameters: readonly DriverValue[]) => Promise<number>;
    /** Run a script of statements. */
    readonly exec: (script: string) => Promise<void>;
    /** Run work in a nested transaction at a depth, undoing only its writes when it fails. */
    readonly nest: <Value>(
        depth: number,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ) => Promise<Value>;
}

/** When a SQLite transaction takes the file's write lock: at its first write, or at once. */
export type SqliteLocking = "deferred" | "immediate";

/** A SQLite connection in its turn, whose statements and transactions run at once. */
export interface SqliteTurn extends SqliteQueryClient {
    /** Run work in a transaction, committing once it settles and rolling back when it fails. */
    readonly transact: <Value>(
        locking: SqliteLocking,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ) => Promise<Value>;
}

/** A SQLite connection whose statements and turns run one at a time, behind earlier work. */
export interface SqliteConnectionClient extends SqliteQueryClient {
    /** Close the physical connection. */
    readonly close: () => Promise<void>;
    /** Run work in the connection's turn, behind earlier work, with the connection to itself. */
    readonly turn: <Value>(work: (turn: SqliteTurn) => Promise<Value>) => Promise<Value>;
}

/** A SQLite connection that reads and replaces its database as one image. */
export interface SqliteImageClient extends SqliteConnectionClient {
    /** Read the database as one image. */
    readonly serialize: () => Promise<Uint8Array>;
    /** Replace the database with an image. */
    readonly deserialize: (image: Uint8Array) => Promise<void>;
    /** Open an empty database in memory on the same engine. */
    readonly empty: (environment: DatabaseEnvironment) => Promise<SqliteImageClient>;
}

/** The prepared statements of one connection by text, least recently used first. */
export class SqliteStatementCache<Statement> {
    /** Prepare a text's statement. */
    readonly #prepare: (sql: string) => Statement;
    /** Release a statement's resources. */
    readonly #finalize: (statement: Statement) => void;
    /** The statements by text, finalized once dropped past the bound. */
    readonly #statements: Cache<Statement>;
    /** The telemetry whose active statement counts the prepares and execution time. */
    readonly #telemetry: DatabaseEnvironment["telemetry"];

    /** The active statement's work counter during a synchronous turn, avoiding context lookups. */
    work: StatementWork | undefined;

    /** Create the cache, counting its takes and evictions as the statement cache. */
    constructor(
        environment: DatabaseEnvironment,
        prepare: (sql: string) => Statement,
        finalize: (statement: Statement) => void,
    ) {
        // keep the prepare, the finalize and the telemetry, and count takes and evictions
        this.#prepare = prepare;
        this.#finalize = finalize;
        this.#telemetry = environment.telemetry;
        this.#statements = new Cache({
            name: "statement",
            capacity: PREPARED_SQL_BYTES,
            weigh: (sql) => Math.max(sql.length, PREPARED_STATEMENT_FLOOR),
            scope: TelemetryScope.of(import.meta.destack.package, environment.telemetry),
            evicted: finalize,
        });
    }

    /** Run a text's statement, preparing it the first time, adding both to the statement's work. */
    run<Value>(sql: string, execute: (statement: Statement) => Value): Value {
        // prepare and finalize giant one-off SQL texts without pinning megabytes of VDBE bytecode
        const { monotonic } = this.#telemetry;
        const work = this.work;
        if (sql.length > CACHED_SQL_LENGTH) {
            const started = monotonic.now();
            const statement = this.#prepare(sql);
            work?.prepare(monotonic.now() - started);
            const executed = monotonic.now();
            try {
                return execute(statement);
            } finally {
                work?.execute(monotonic.now() - executed);
                this.#finalize(statement);
            }
        }

        // take the statement, timing a prepare
        const statement = this.#statements.take(sql, () => {
            // prepare it on a miss, adding the time to the statement's work
            const started = monotonic.now();
            const created = this.#prepare(sql);
            work?.prepare(monotonic.now() - started);

            return created;
        });

        // execute it, timing the engine's work
        const executed = monotonic.now();
        try {
            return execute(statement);
        } finally {
            work?.execute(monotonic.now() - executed);
        }
    }

    /** Finalize every statement. */
    close(): void {
        for (const statement of this.#statements.values()) {
            this.#finalize(statement);
        }
        this.#statements.clear();
    }
}

/** The pool name of an in-memory database's queue, as SQLite names such a database. */
export const MEMORY_POOL = ":memory:";

/** Work run one piece at a time, in arrival order, each waiting for its turn a bounded time. */
export class SqliteWorkQueue {
    /** How long work waits for its turn before failing, in milliseconds. */
    readonly #wait: number;
    /** The tail of the waiting work. */
    #tail: Promise<unknown> = Promise.resolve();
    /** The work queued or running now. */
    #pending = 0;
    /** The work running now: its scheduler, end and span context, absent while none runs. */
    #running:
        | {
              readonly scheduler: Scheduler;
              readonly settled: Promise<unknown>;
              readonly context: ReturnType<Environment["telemetry"]["context"]["active"]>;
          }
        | undefined;
    /** The worlds waiting for a turn, by their schedulers, with how much of each waits. */
    readonly #waiting = new Map<Scheduler, number>();
    /** The turns queued behind earlier work, oldest first. */
    readonly #queued: QueuedTurn[] = [];
    /** The timer refusing the oldest queued turn at its deadline, absent while none waits. */
    #watch: { readonly clock: DatabaseEnvironment["clock"]; readonly timer: number } | undefined;
    /** The queue's spans and durations, as a pool of one connection. */
    readonly #scope: TelemetryScope;
    /** The telemetry whose active context each turn runs in, as its work was queued. */
    readonly #telemetry: Environment["telemetry"];
    /** The pool's name, as OpenTelemetry's `db.client.connection.pool.name` reports it. */
    readonly #pool: string;
    /** The pool's wait-time metric attributes. */
    readonly #poolAttributes: Readonly<Record<string, string>>;
    /** The idle connection counter attributes. */
    readonly #idleAttributes: Readonly<Record<string, string>>;
    /** The used connection counter attributes. */
    readonly #usedAttributes: Readonly<Record<string, string>>;
    /** The connections idle and in use. */
    readonly #connectionStates;
    /** The wait-time histogram recorded on each turn. */
    readonly #waitTime;

    /** Queue a named file's work, failing work whose turn does not come within the wait. */
    constructor(telemetry: Environment["telemetry"], name: string, wait = TURN_WAIT_MILLISECONDS) {
        // count the file's one connection idle, then store the wait
        this.#pool = name;
        this.#poolAttributes = { "db.client.connection.pool.name": name };
        this.#idleAttributes = {
            "db.client.connection.pool.name": name,
            "db.client.connection.state": "idle",
        };
        this.#usedAttributes = {
            "db.client.connection.pool.name": name,
            "db.client.connection.state": "used",
        };
        this.#scope = TelemetryScope.of(import.meta.destack.package, telemetry);
        this.#telemetry = telemetry;
        this.#waitTime = this.#scope.metric.histogram(WAIT, {
            unit: "s",
            attributes: {
                "db.client.connection.pool.name": [this.#pool],
            },
        });
        this.#connectionStates = this.#scope.metric.upDownCounter("db.client.connection.count", {
            unit: "{connection}",
            attributes: {
                "db.client.connection.pool.name": [this.#pool],
                "db.client.connection.state": ["idle", "used"],
            },
        });
        this.#connectionStates.add(1, this.#idleAttributes);
        this.#wait = wait;
    }

    /** Wait for a connection, recording how long the wait took, on the spans waiting too. */
    #measureWait<Value>(run: () => Promise<Value>): Promise<Value> {
        const waiting = this.#telemetry.context.active();

        return this.#scope.measure(WAIT, this.#poolAttributes, run, (seconds) => {
            SpanPath.add(waiting, { [WAIT]: seconds });
        });
    }

    /** Count an idle connection as used. */
    #use(): void {
        this.#connectionStates.add(-1, this.#idleAttributes);
        this.#connectionStates.add(1, this.#usedAttributes);
    }

    /** Count a used connection as idle. */
    #release(): void {
        this.#connectionStates.add(-1, this.#usedAttributes);
        this.#connectionStates.add(1, this.#idleAttributes);
    }

    /** Run work after the earlier work, refusing it once its turn outlasts the wait. */
    run<Value>(
        work: () => Promise<Value>,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
    ): Promise<Value> {
        // run immediately without a wait hop when the queue is idle
        const { context } = this.#telemetry;
        const queuing = context.active();
        if (this.#pending === 0) {
            this.#waitTime.record(0, this.#poolAttributes);
            SpanPath.add(queuing, { [WAIT]: 0 });
            this.#pending = 1;
            const running = this.#start(work, environment.scheduler, queuing, false);
            const result = running.finally(() => {
                this.#pending -= 1;
            });
            this.#tail = result.then(
                () => undefined,
                () => undefined,
            );

            return result;
        }

        // wait for the turn behind earlier work, then start
        const turn = this.#tail;
        const start = () =>
            context.active() === queuing
                ? this.#start(work, environment.scheduler, queuing, true)
                : context.with(queuing, () =>
                      this.#start(work, environment.scheduler, queuing, true),
                  );
        const queued = this.#measureWait(() => this.#turn(turn, environment, queuing)).then(start);
        this.#pending += 1;

        // count it done before its caller continues, so the caller's next work finds the queue idle
        const result = queued.finally(() => {
            this.#pending -= 1;
        });

        // queue later work behind this one and earlier work
        const settled = result.then(
            () => undefined,
            () => undefined,
        );
        this.#tail = Promise.all([turn, settled]);

        return result;
    }

    /** Start work in its turn, keeping the time of every other world waiting behind it. */
    #start<Value>(
        work: () => Promise<Value>,
        scheduler: Scheduler,
        context: ReturnType<Environment["telemetry"]["context"]["active"]>,
        isContended: boolean,
    ): Promise<Value> {
        // run the work, counting connection usage on contended turns to avoid per-statement metric hashing
        if (isContended) {
            this.#use();
        }
        const running = work();
        const settled = running.then(
            () => undefined,
            () => undefined,
        );
        this.#running = { scheduler, settled, context };
        settled
            .then(() => {
                if (isContended) {
                    this.#release();
                }
                if (this.#running?.settled === settled) {
                    this.#running = undefined;
                }
            })
            .catch(reportError);

        // keep the other worlds waiting for the file from moving time past it
        for (const waiting of this.#waiting.keys()) {
            if (waiting !== scheduler) {
                waiting.waitUntil(settled).catch(reportError);
            }
        }

        return running;
    }

    /** Wait for a turn after earlier work, or refuse it once the wait ends first. */
    #turn(
        turn: Promise<unknown>,
        environment: Pick<DatabaseEnvironment, "clock" | "scheduler">,
        context: ReturnType<Environment["telemetry"]["context"]["active"]>,
    ): Promise<void> {
        // keep this world's time while another world's work runs ahead
        const { clock, scheduler } = environment;
        this.#waiting.set(scheduler, (this.#waiting.get(scheduler) ?? 0) + 1);
        const running = this.#running;
        if (running !== undefined && running.scheduler !== scheduler) {
            scheduler.waitUntil(running.settled).catch(reportError);
        }

        // queue the turn with its deadline, refused by the queue's one watch once it passes
        const queued = new Promise<void>((resolve, reject) => {
            // record the turn
            const waiting: QueuedTurn = {
                deadline: clock.now() + this.#wait,
                isDone: false,
                reject,
            };
            this.#queued.push(waiting);

            // take the turn once the earlier work ends, unless refused, stopping the watch once none waits
            turn.then(() => {
                if (!waiting.isDone) {
                    waiting.isDone = true;
                    resolve();
                }
                this.#settle();
            }).catch(reportError);

            // watch the deadlines while any turn waits
            if (this.#watch === undefined) {
                this.#follow(clock);
            }
        });

        // list the turn in a stalled world with the spans holding and waiting for the file
        scheduler.block(queued, () => {
            const holder =
                this.#running === undefined ? undefined : SpanPath.of(this.#running.context);
            const waiter = SpanPath.of(context);

            return {
                "db.client.connection.pool.name": this.#pool,
                ...(holder === undefined ? {} : { "destack.turn.holder": holder }),
                ...(waiter === undefined ? {} : { "destack.turn.waiter": waiter }),
            };
        });

        return queued.finally(() => this.#leave(scheduler));
    }

    /** Refuse the turns past their deadlines, then time the next deadline. */
    #follow(clock: DatabaseEnvironment["clock"]): void {
        // read the span whose transaction has the connection
        this.#watch = undefined;
        const path = this.#running === undefined ? undefined : SpanPath.of(this.#running.context);
        const message =
            path === undefined
                ? `the connection is unavailable: a transaction still had it after ${this.#wait} ms`
                : `the connection is unavailable: a transaction in span '${path}' still had it after ${this.#wait} ms`;

        // refuse the turns past their deadlines
        let oldest = this.#oldest();
        while (oldest !== undefined && oldest.deadline <= clock.now()) {
            oldest.isDone = true;
            oldest.reject(DatabaseError.of("CONNECTION_UNAVAILABLE", message));
            oldest = this.#oldest();
        }

        // time the next deadline with a timer, which stops cheaper than a sleep
        if (oldest !== undefined) {
            const timer = clock.setTimeout(
                () => this.#follow(clock),
                oldest.deadline - clock.now(),
            );
            this.#watch = { clock, timer };
        }
    }

    /** Read the oldest turn still waiting, dropping the ones done. */
    #oldest(): QueuedTurn | undefined {
        while (this.#queued[0]?.isDone === true) {
            this.#queued.shift();
        }

        return this.#queued[0];
    }

    /** Stop the watch once no turn waits. */
    #settle(): void {
        if (this.#oldest() === undefined && this.#watch !== undefined) {
            this.#watch.clock.clearTimeout(this.#watch.timer);
            this.#watch = undefined;
        }
    }

    /** Stop counting one piece of a world's waiting work. */
    #leave(scheduler: Scheduler): void {
        const count = (this.#waiting.get(scheduler) ?? 0) - 1;
        if (count === 0) {
            this.#waiting.delete(scheduler);
        } else {
            this.#waiting.set(scheduler, count);
        }
    }
}

/** A turn queued behind earlier work. */
interface QueuedTurn {
    /** When the turn is refused, on the queue's clock. */
    readonly deadline: number;
    /** Whether the turn came or was refused. */
    isDone: boolean;
    /** Refuse the turn. */
    readonly reject: (error: unknown) => void;
}

/** Nested transactions as SQL savepoints, for clients that accept savepoint statements. */
export const SqliteSavepoint = {
    /** Run work in a savepoint at a depth, rolling back to it when the work fails. */
    async run<Value>(
        client: SqliteQueryClient,
        depth: number,
        operation: (client: SqliteQueryClient) => Promise<Value>,
    ): Promise<Value> {
        const name = `"destack_savepoint_${depth}"`;
        await client.run(`SAVEPOINT ${name}`, []);
        try {
            const result = await operation(client);
            await client.run(`RELEASE SAVEPOINT ${name}`, []);

            return result;
        } catch (error) {
            // report both failures when the savepoint cannot be restored
            try {
                await client.run(`ROLLBACK TO SAVEPOINT ${name}`, []);
                await client.run(`RELEASE SAVEPOINT ${name}`, []);
            } catch (rollback) {
                throw new AggregateError(
                    [error, rollback],
                    "SQLite savepoint and rollback failed",
                    {
                        cause: rollback,
                    },
                );
            }

            throw error;
        }
    },
};
