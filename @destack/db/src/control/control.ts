import type { DatabaseConnection } from "../database/index.ts";
import { DatabaseError } from "../error/index.ts";
import { LockHolder } from "../limit/index.ts";
import type { Tracker } from "../tracker/index.ts";
import { Change, LogColumn } from "../log/index.ts";
import type { LogCursor } from "../log/log.ts";
import { LOG, LOG_CHECKPOINT } from "../log/schema.ts";
import { and, eq, gt, gte, lte, min, or, type SQL, sql } from "../sql/index.ts";
import { now, Now } from "../query/now.ts";
import {
    Condition,
    type Match,
    ModelQueryBuilder,
    Namespace,
    JsonKey,
    Predicate,
    type Relation,
    Scalar,
} from "../query/index.ts";
import {
    type ColumnValue,
    TABLE,
    type Row,
    type RowImage,
    type Select,
    type Table,
} from "../table/index.ts";
import { canonicalize, found, nth, present, schema, Uuid } from "@destack/schema";
import { type Link, TelemetryScope } from "@destack/telemetry";
import type {} from "@destack/package/import-meta";
import { PackageName } from "@destack/package";
import { ErrorCondition, Failure } from "@destack/error";
import {
    Clock,
    RetryPolicy,
    Telemetry,
    untilAborted,
    waitAborted,
    type Environment,
} from "@destack/environment";
import type { Alarm } from "./alarm.ts";

/** The milliseconds in a second, as OpenTelemetry records durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The tracker topic a loop announces releasing its locks on. */
const RELEASED_TOPIC = "control/released";

/** The retry of a failed reconciliation, doubling from a second up to 5 minutes. */
const RETRY = RetryPolicy.of({ maximumInterval: 5 * 60_000 });

/** How long a key may fail transiently before its failures are reported: a minute. */
const TRANSIENT_REPORT_MILLISECONDS = 60_000;

/** The transient failures a key reaches before a report, its retries 1, 2 and 4 s apart. */
const TRANSIENT_REPORT_ATTEMPTS = 4;

/** How long a stopping loop waits for its passes: controller-runtime's 30 s shutdown default. */
const STOP_MILLISECONDS = 30_000;

/** The passes a key may run at one instant before its loop fails: a key converging takes a few. */
const LIVELOCK_PASSES = 100;

/** How long a reconciliation runs before it is logged as slow: 10 s, far past a pass's budget. */
const SLOW_PASS_MILLISECONDS = 10_000;

/** The most links a pass has, OpenTelemetry's default span link limit. */
const LINK_LIMIT = 128;

/** What makes a key due: a change, a listing, a retry, a released lock or its rows' next page. */
type Wake = "change" | Listing | "retry" | "release" | "page";

/** What lists a job's keys: the loop's start, its set's activation, a watch or a row come due. */
type Listing = "start" | "activation" | "watch" | "time";

/** A due key: when it is due, what made it so, and the spans of the transactions that did. */
interface DueKey {
    /** The time the key is due at, in UTC epoch milliseconds. */
    at: number;
    /** What set the time the key is due at. */
    wake: Wake;
    /** The spans of the transactions whose changes made it due. */
    readonly links: Link[];
}

/** The most matching rows one reconciliation takes: 1,000 rows of about 0.5 KB, half a megabyte. */
const KEY_ROWS = 1000;

/** The fields of a key, as its canonical JSON text has them. */
const KEY_FIELDS = schema.record(schema.string(), Scalar);

/** A projection's key, its key field's value as text. */
const ProjectionKey = schema.union([schema.string(), schema.number()]).transform(String);

/** The most compiled stored conditions a loop keeps: 10,000 at about 1 KB each, about 10 MB. */
const STORED_CONDITIONS = 10_000;

/** How long the log keeps changes past a stopped loop's position: a week. */
const POSITION_HOLD_MILLISECONDS = 7 * 24 * 60 * 60_000;

/** How often a loop saves a set's position at most: Kafka's default auto-commit interval. */
const POSITION_INTERVAL_MILLISECONDS = 5000;

/** The key of a cursor's one checkpoint. */
const ONE_CHECKPOINT = "";

/** The fields that group a controller's rows into one key, in JSON form. */
export type KeyFields = Readonly<Record<string, Scalar>>;

/** Another table whose changed rows wake the keys they reference, along a path of references. */
export interface Watch<Watched extends Table = Table> {
    /** The watched table. */
    readonly table: Watched;
    /** The relations from a changed row to the rows holding the keys, none for the row itself. */
    readonly path?: readonly Relation[];
    /** The job's columns equal to the reached rows' columns, its key fields by name by default. */
    readonly on?: Readonly<Record<string, string>>;
    /** The job's rows with a stored condition the changed row must match, as stored queries. */
    readonly matches?: {
        /** The column with the stored condition. */
        readonly column: string;
        /** The job's rows that count, every row when absent. */
        readonly where?: Condition;
    };
    /** Whether a change reaching a row lists the job again instead of waking keys. */
    readonly isListing?: boolean;
    /** The changed rows that wake keys, every row when absent. */
    readonly where?: Condition;
    /** The fields the job reads of the watched rows, whose change wakes keys. */
    readonly fields: readonly (keyof RowImage<Watched> & string)[];
    /** Whether observations of its rows wake keys too, as an owner waits for what it owns. */
    readonly isObserving?: boolean;
}

/** What a controller does with the rows matching its condition: converge them, or follow them. */
type Work<Definition extends Table> =
    | {
          /** Converge one key's matching rows and return, writing them out of the condition. */
          reconcile(
              rows: readonly Select<Definition>[],
              reconciliation: Reconciliation,
          ): Promise<void>;
      }
    | {
          /** Keep one key's work running in the process while its rows match, until stopped. */
          follow(rows: readonly Select<Definition>[], following: Following): Promise<void>;
      };

/** A table's reactive behavior: the rows with work, and what to do with them. */
export type Controller<Definition extends Table = Table> = {
    /** The controller's name in reports and locks. */
    readonly name: string;
    /** The rows with the work. */
    readonly table: Definition;
    /** The condition of the rows with work now, which may compare time fields to `now`. */
    readonly when: Condition<RowImage<Definition>>;
    /** The fields grouping rows worked on together, the primary key's by default. */
    readonly by?: readonly (keyof RowImage<Definition> & string)[];
    /** The other rows the work reads, whose changed fields select keys. */
    readonly reads?: readonly Watch[];
    /** The most keys it works on at once, one by default. */
    readonly concurrency?: number;
} & Work<Definition>;

/** Rows derived from inputs by key, absent ones included, projected again as the inputs change. */
export interface Projection {
    /** The projection's name in reports and locks. */
    readonly name: string;
    /** The key's field name, which its watches map. */
    readonly key: string;
    /** The rows the projection reads, whose changed fields touch keys. */
    readonly reads: readonly Watch[];
    /** Every key: the distinct values of some inputs' columns. */
    readonly all: readonly {
        /** An input defining keys. */
        readonly table: Table;
        /** Its column holding the key. */
        readonly column: string;
        /** Its rows that define keys, every row when absent. */
        readonly where?: Condition;
    }[];
    /** Where its result lives: in rows, or in the process, which lists it at each start. */
    readonly result: "rows" | "process";
    /** Project one key from its inputs as they are now. */
    readonly project: (key: string, reconciliation: Reconciliation) => Promise<void>;
    /** The most keys it projects at once, one by default. */
    readonly concurrency?: number;
}

/** A position in the log: some tables' changes past one checkpoint, each taken once. */
export interface Cursor extends LogCursor {
    /** Whether hosts share it by claiming pages, so a pass reads again for untaken changes. */
    readonly isClaimed?: boolean;
    /** The read tables whose observations wake it too, none by default. */
    readonly observed?: readonly Table[];
    /** How long its first untaken change waits before it is taken, in ms. */
    readonly batch?: number;
    /** Take the changes past its checkpoint, moving the checkpoint past them. */
    readonly take: (reconciliation: Reconciliation) => Promise<void>;
    /** Write what it deferred once the loop goes idle or stops, such as its checkpoint. */
    readonly settle?: () => Promise<void>;
}

/** What a loop runs: controllers over rows, projections over inputs, and cursors over the log. */
export interface ControllerSet {
    /** The controllers converging or following rows. */
    readonly controllers: readonly Controller[];
    /** The projections deriving rows from inputs by key. */
    readonly projections: readonly Projection[];
    /** The cursors taking changes past their checkpoints. */
    readonly cursors: readonly Cursor[];
    /** Wait until the set may run. */
    readonly activation?: (signal: AbortSignal) => Promise<void>;
    /** The name of its position in the log, none to list its jobs at every start. */
    readonly position?: string;
}

/** What a stopped loop leaves of one set: the last change its jobs saw, and the keys still owed. */
interface Handover {
    /** The sequence of the last change the set's continued jobs were woken for. */
    readonly after: number;
    /** The keys each continued job still owed a pass, by the job's name. */
    readonly owed: ReadonlyMap<string, readonly string[]>;
}

/** One job of a loop: a controller, a projection or a cursor, each locked and retried alike. */
type Job = Controller | Projection | Cursor;

/** One running reconciliation of a key. */
export interface Reconciliation {
    /** The key worked on: a projection's key value, else the grouping fields as canonical JSON. */
    readonly key: string;
    /** Abort once the loop stops or the key's rows no longer match. */
    readonly signal: AbortSignal;
    /** Wait for the key's rows to change again while it reconciles. */
    readonly changed: () => Promise<void>;
}

/** One running follow of a key, which reports once it caught up with its source. */
export interface Following extends Reconciliation {
    /** Report the follow caught up with its source, once per follow, which settling waits for. */
    readonly synced: () => void;
}

/** Reconciliations of keys whose work another host may end, such as by cancelling it. */
export const Reconciliation = {
    /** Run work with a signal that aborts once the reconciliation stops. */
    async runUntil<Result>(
        reconciliation: Reconciliation,
        stop: () => Promise<Error | undefined>,
        work: (signal: AbortSignal) => Promise<Result>,
    ): Promise<Result> {
        // check again at each change of the key until the work settles
        const ended = new AbortController();
        const settled = new AbortController();
        const settling = new Promise<void>((resolve) => {
            settled.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        const watching = (async () => {
            while (!settled.signal.aborted) {
                await Promise.race([reconciliation.changed(), settling]);
                const reason = settled.signal.aborted ? undefined : await stop();
                if (reason !== undefined) {
                    ended.abort(reason);

                    return;
                }
            }
        })();

        // run the work until it settles and stop checking
        try {
            return await work(AbortSignal.any([ended.signal, reconciliation.signal]));
        } finally {
            settled.abort();
            await watching;
        }
    },
};

/** A key's backoff: its failures in a row, the last failure and whether it was reported. */
interface Backoff {
    /** The failures in a row. */
    readonly count: number;
    /** The last failure. */
    readonly failure: Failure;
    /** Whether the loop reported the last failure, or an earlier one of the same reason. */
    readonly isReported: boolean;
}

/** A comparison of a field to the loop's time, which turns true as time passes. */
interface TimeTerm {
    /** The compared field. */
    readonly field: string;
    /** Whether the field may equal the time. */
    readonly isInclusive: boolean;
    /** The compared time. */
    readonly now: Now;
}

/** A controller compiled for the loop: its conditions, time terms and key fields. */
interface Compiled {
    /** The declared controller. */
    readonly controller: Controller;
    /** The condition, matched in memory with the loop's time bound. */
    readonly when: Match;
    /** The comparisons to the loop's time. */
    readonly terms: readonly TimeTerm[];
    /** The comparisons of each OR branch with the top's, or the top's alone without branches. */
    readonly branches: readonly (readonly TimeTerm[])[];
    /** The placeholders of the loop's time the condition reads, by name with their offsets. */
    readonly times: ReadonlyMap<string, Now>;
    /** The fields grouping rows into one key. */
    readonly key: readonly string[];
    /** The fields the condition reads, whose change by an observation selects a row again. */
    readonly fields: ReadonlySet<string>;
}

/** Run controllers over one database. */
export class ControlLoop {
    /** The database with the controllers' rows and the log that selects keys. */
    readonly database: DatabaseConnection;
    /** The stored conditions of matching watches, compiled by table and JSON. */
    readonly #conditions = new Map<string, Match>();
    /** The job sets. */
    readonly sets: readonly ControllerSet[];
    /** Every set's jobs. */
    readonly #control: ControllerSet;
    /** The jobs waiting for activation. */
    readonly #inactive = new Set<Job>();
    /** Settles after the first listing. */
    readonly #started = Promise.withResolvers<void>();
    /** The controllers, projections and cursors as one list of jobs. */
    readonly #jobs: readonly Job[];
    /** Each controller compiled, by controller. */
    readonly #compiled: Map<Job, Compiled>;
    /** The loop's spans and captures, on the database's telemetry. */
    readonly #instruments: TelemetryScope;
    /** The wait of each pass for its key's lock, by job and kind. */
    readonly #waits;
    /** The time each follow took to catch up, by job. */
    readonly #catchUps;
    /** The keys a table's changes made due or due sooner, by job and table. */
    readonly #keyWakes;
    /** Counts each listing of a job's keys, by the job and what listed it. */
    readonly #listings;
    /** The host clock the waits and catch-ups read. */
    readonly #monotonic: Environment["telemetry"]["monotonic"];
    /** How a transiently failed key retries. */
    readonly #retry: RetryPolicy;
    /** The keys due, by controller and key. */
    readonly #due = new Map<Job, Map<string, DueKey>>();
    /** The due keys, earliest first. */
    readonly #queue = new DueQueue();
    /** When each controller lists its rows again as the earliest waiting one comes due. */
    readonly #wakes = new Map<Job, number>();
    /** The consecutive failures by controller and key. */
    readonly #failures = new Map<Job, Map<string, Backoff>>();
    /** When each key first failed transiently in its current run of failures. */
    readonly #transient = new Map<Job, Map<string, number>>();
    /** The keys reconciling now by controller with their abort controllers. */
    readonly #running = new Map<Job, Map<string, AbortController>>();
    /** Whether the loop is stopping. */
    #isStopping = false;
    /** The instant the pass counts are for. */
    #instant = -Infinity;
    /** The passes each key ran at that instant, by controller and key. */
    readonly #passes = new Map<string, number>();
    /** Each controller's latest listing, which the next one waits for. */
    readonly #listing = new Map<Job, Promise<void>>();
    /** The running reconciliations and follows. */
    readonly #reconciling = new Set<Promise<void>>();
    /** The running keys not settled yet, a follow settling once synced. */
    readonly #unsettled = new Set<symbol>();
    /** The tracker whose instance locks each key, when other connections share the database. */
    readonly #tracker?: Tracker;
    /** The holder of the controllers' locks, when other connections share the database. */
    readonly #holder?: LockHolder;
    /** Whether the loop leads each controller, settled once its lock is taken or refused. */
    readonly #leading = new Map<Job, Promise<boolean>>();
    /** The keys waiting for another holder's lock, run again once it releases or stops. */
    readonly #waiting = new Map<Job, Set<string>>();
    /** The count of other holders' releases and stops, which a refused take compares. */
    #releases = 0;
    /** The host's wake-up for the earliest due key. */
    readonly #alarm?: Alarm;
    /** The clock keys come due at, the database's. */
    readonly #clock: Clock;
    /** How long a key may fail transiently before its failures are reported. */
    readonly #transientFor: number;
    /** The earliest due time the alarm is set to, absent for none. */
    #alarmed: number | undefined;
    /** The due time of the key that began the running reconciliations. */
    #busy: number | undefined;
    /** The callers waiting until no key is due now or unsettled, or the loop fails. */
    #idle: PromiseWithResolvers<void>[] = [];
    /** The abort of every loop once a controller fails undeclared, its reason the failure. */
    readonly #failing = new AbortController();
    /** Whether the log listens to other writers' commits, which idle waits for. */
    #isListening = false;
    /** Whether every controller was listed once since the loop started. */
    #isListed = false;
    /** The sequence of the last change whose jobs the follow selected. */
    #selected = 0;
    /** The log sequence the follow consumed, moved forward by the follow and by idle checks. */
    #followed = 0;
    /** Aborts once an idle check found the follow behind a compaction, making it list again. */
    #relisting = new AbortController();
    /** The logged tables the controllers read and watch, which the follow reads, one per name. */
    readonly #watched: readonly Table[];
    /** Whether the loop stopped, after which nothing more runs. */
    #isStopped = false;
    /** The waiters for a change of each running key, by controller. */
    readonly #changes = new Map<Job, Map<string, (() => void)[]>>();
    /** Aborts once work arrives after the worker last looked for it. */
    #woken = new AbortController();
    /** The jobs a start continues from their set's position. */
    readonly #continued: ReadonlySet<Job>;
    /** Each set's position as the loop last read or wrote it, absent before the first. */
    readonly #checkpointed = new Map<ControllerSet, number>();
    /** The time each set's position was last written at, in UTC epoch milliseconds. */
    readonly #written = new Map<ControllerSet, number>();
    /** How often the loop saves a set's position at most, in milliseconds. */
    readonly #positionInterval: number;
    /** What the stopped loop this one continues left of each set, by the set's position name. */
    readonly #previous: ReadonlyMap<string, Handover>;
    /** What this loop leaves of each set once stopped, by the set's position name. */
    #handover: ReadonlyMap<string, Handover> = new Map();
    /** The sets whose continued jobs owed nothing when the loop was stopped. */
    #settledAtStop: readonly ControllerSet[] = [];

    /** Create the loop. */
    constructor(
        database: DatabaseConnection,
        sets: readonly ControllerSet[],
        options: {
            /** How a transiently failed key retries. */
            readonly retry?: Partial<RetryPolicy>;
            /** Set a wake-up for the earliest due key, so an evicted instance runs it. */
            readonly alarm?: Alarm;
            /** How long a key may fail transiently before its failure is captured. */
            readonly transientFor?: number;
            /** The stopped loop of this process whose sets it continues. */
            readonly previous?: ControlLoop;
            /** How often it saves a set's position at most, in milliseconds. */
            readonly positionInterval?: number;
        } = {},
    ) {
        // start idle
        this.database = database;
        this.sets = sets;
        const control: ControllerSet = {
            controllers: sets.flatMap((set) => set.controllers),
            projections: sets.flatMap((set) => set.projections),
            cursors: sets.flatMap((set) => set.cursors),
        };
        this.#control = control;
        for (const set of sets.filter((each) => each.activation !== undefined)) {
            for (const job of [...set.controllers, ...set.projections, ...set.cursors]) {
                this.#inactive.add(job);
            }
        }
        const jobs: readonly Job[] = [
            ...control.controllers,
            ...control.projections,
            ...control.cursors,
        ];
        this.#jobs = jobs;
        this.#continued = new Set(
            sets
                .filter((set) => set.position !== undefined)
                .flatMap((set): Job[] => [...set.controllers, ...set.projections])
                .filter(
                    (job) =>
                        ControlLoop.#isContinuable(job) &&
                        ControlLoop.#tables(job).every(
                            (table) => table[TABLE].retention !== "none",
                        ),
                ),
        );
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            database.state.environment.telemetry,
        );
        this.#instruments = instruments;
        const passed = {
            "destack.controller.name": jobs.map((job) => job.name),
            "destack.controller.kind": ["reconcile", "follow", "project", "take"],
        };
        this.#monotonic = database.state.environment.telemetry.monotonic;
        this.#waits = instruments.metric.histogram("destack.controller.wait_time", {
            unit: "s",
            attributes: passed,
        });
        this.#catchUps = instruments.metric.histogram("destack.controller.catch_up.duration", {
            unit: "s",
            attributes: passed,
        });
        const watched = jobs.flatMap((job) =>
            "reads" in job ? (job.reads ?? []).map((watch) => watch.table) : [],
        );
        const owned = control.controllers.map((controller) => controller.table);
        this.#keyWakes = instruments.metric.counter("destack.controller.wakes", {
            unit: "{wake}",
            attributes: {
                "destack.controller.name": passed["destack.controller.name"],
                "db.collection.name": [
                    ...new Set([...watched, ...owned].map((table) => table[TABLE].sqlName)),
                ],
            },
        });
        this.#listings = instruments.metric.counter("destack.controller.listings", {
            unit: "{listing}",
            attributes: {
                "destack.controller.name": passed["destack.controller.name"],
                "destack.wake.kind": ["start", "activation", "watch", "time"],
            },
        });
        this.#retry = { ...RETRY, ...options.retry };
        this.#clock = database.state.environment.clock;
        this.#transientFor = options.transientFor ?? TRANSIENT_REPORT_MILLISECONDS;
        if (options.alarm !== undefined) {
            this.#alarm = options.alarm;
        }
        this.#previous = options.previous === undefined ? new Map() : options.previous.#handover;
        this.#positionInterval = options.positionInterval ?? POSITION_INTERVAL_MILLISECONDS;

        // lock each controller as this loop when instances share the database
        if (database.isShared) {
            const { tracker } = database;
            const holder = Uuid.v4(database.state.environment.random);
            this.#tracker = tracker;
            this.#holder = new LockHolder(database, tracker.instance, holder, (instance) =>
                tracker.isLive(instance),
            );
        }

        // refuse a read with both a path and stored conditions, or of a field its table does not log
        for (const job of jobs.filter((each) => !ControlLoop.#isCursor(each))) {
            const reads = ControlLoop.#isCursor(job) ? [] : (job.reads ?? []);
            for (const read of reads) {
                const logged = read.table[TABLE].logged;
                const unknown = read.fields.filter((field) => !Object.hasOwn(logged, field));
                if (read.matches !== undefined && read.path !== undefined) {
                    throw new TypeError(`job '${job.name}' matches stored conditions along a path`);
                } else if (unknown.length > 0) {
                    throw new TypeError(
                        `job '${job.name}' reads fields '${unknown.join("', '")}' that table '${read.table[TABLE].sqlName}' does not log`,
                    );
                }
            }
        }

        // compile each controller, and read the logged tables they read once per name
        this.#compiled = new Map(
            control.controllers.map((controller) => [controller, ControlLoop.#compile(controller)]),
        );
        const read = jobs.flatMap((each) => ControlLoop.#tables(each));
        this.#watched = [
            ...new Map(read.map((table) => [table[TABLE].sqlName, table])).values(),
        ].filter((table) => table[TABLE].retention !== "none");
        for (const controller of jobs) {
            this.#due.set(controller, new Map());
            this.#failures.set(controller, new Map());
            this.#running.set(controller, new Map());
        }
    }

    /** Run the controllers until the signal aborts. */
    async run(signal: AbortSignal): Promise<void> {
        // log the loop's start
        const store = { "db.namespace": this.database.state.name };
        this.#instruments.log.info("destack.controller.loop.started", store);

        // stop every loop once one or a controller fails, the first failure kept
        const running = AbortSignal.any([signal, this.#failing.signal]);

        // log the keys a stop waits for
        running.addEventListener(
            "abort",
            () => {
                this.#isStopping = true;
                this.#instruments.log.info("destack.controller.loop.stopping", {
                    ...store,
                    "destack.controller.keys": this.#runningKeys(),
                });
                this.#leave();
            },
            { once: true },
        );
        const stopping = (loop: Promise<void>) =>
            loop.catch((error: unknown) => {
                this.#failing.abort(error);
            });

        // run the waiting keys again once another holder releases its locks or stops, or the tracker syncs
        const tracker = this.#tracker;
        const unwatch = [
            tracker?.watchStopped(() => this.#requeueWaiting()),
            tracker?.listen(RELEASED_TOPIC, () => this.#requeueWaiting()),
        ];
        void tracker?.waitSynced().then(() => {
            if (!this.#isStopped) {
                this.#requeueWaiting();
            }
        });
        try {
            // wait for every loop to end, its running reconciliations included
            await Promise.all(
                [
                    this.#listen(running),
                    this.#follow(running),
                    ...this.sets.map((set) => this.#activate(set, running)),
                    this.#listUnlogged(running),
                    this.#work(running),
                ].map(stopping),
            );

            // fail with the first failure that stopped the loops
            if (this.#failing.signal.aborted) {
                throw this.#failing.signal.reason;
            }
        }
        // release this instance's locks and settle the idle waiters
        finally {
            const reason: unknown = running.reason;
            this.#instruments.log.info("destack.controller.loop.stopped", {
                ...store,
                "destack.controller.reason": Failure.of(reason).message,
            });
            this.#isStopped = true;
            for (const stop of unwatch) {
                stop?.();
            }
            for (const waiter of this.#idle.splice(0)) {
                this.#settleIdle(waiter);
            }
            // write what the cursors deferred while this instance still holds their locks
            if (!this.database.state.isClosing) {
                await this.#settleCursors();
                await this.#settlePositions(this.#unsaved(this.#settledAtStop, 0));
            }

            // leave a closing database's locks for the next instance to take over
            if (tracker !== undefined && !this.database.state.isClosing) {
                const leading = await Promise.all(this.#leading.values());
                if (leading.some(Boolean)) {
                    await present(this.#holder, "the loop's lock holder").release();
                }
                tracker.broadcast(RELEASED_TOPIC, null);
            }
        }
    }

    /** The keys waiting or settling: due now and not running, or running and not yet settled. */
    get depth(): number {
        // count each due key once, leaving the running keys their settling counts
        const at = this.#clock.now();
        let due = 0;
        for (const [controller, keys] of this.#due) {
            const running = found(this.#running, controller);
            for (const [key, entry] of keys) {
                due += entry.at <= at && !running.has(key) ? 1 : 0;
            }
        }

        return due + this.#unsettled.size;
    }

    /** Settle once no key is due or reconciling, every follow synced and every change received. */
    idle(deadline?: number): Promise<void> {
        // settle at once when the loop stopped, failing with a controller's failure
        if (this.#isStopped) {
            return this.#failing.signal.aborted
                ? Promise.reject(this.#failing.signal.reason)
                : Promise.resolve();
        }

        // wait for the loop to report itself idle once woken
        const waiter = Promise.withResolvers<void>();
        const { promise, resolve } = waiter;
        this.#idle.push(waiter);
        this.#wake();
        if (deadline === undefined) {
            return promise;
        }

        // settle at the deadline on the clock while late keys go on running and the alarm stays due
        const settled = new AbortController();
        this.#clock.sleep(deadline - this.#clock.now(), settled.signal).then(resolve, () => {});

        return promise.finally(() => settled.abort());
    }

    /** Compile a controller: its condition, the comparisons to the loop's time and its key. */
    static #compile(controller: Controller): Compiled {
        // find the comparisons to the loop's time at the top of the condition
        const top = ControlLoop.#termsOf(controller.when);

        // find each OR branch's own comparisons, which join the top's
        const either: unknown = controller.when["OR"];
        const branches = (Array.isArray(either) ? either : [])
            .filter(Condition.is)
            .map((branch) => [...top, ...ControlLoop.#termsOf(branch)]);
        const terms = [...top, ...branches.flat().filter((term) => !top.includes(term))];

        // refuse a reconcile of every row, which has no work to tell apart
        if ("reconcile" in controller && Object.keys(controller.when).length === 0) {
            throw new TypeError(
                `controller '${controller.name}' reconciles every row: declare its condition`,
            );
        }

        // refuse the loop's time anywhere but a field's upper bound at the top of the condition
        if (ControlLoop.#countNows(controller.when) !== terms.length) {
            throw new TypeError(
                `controller '${controller.name}' compares now outside a field's lt or lte at the top of its condition or of its OR's branches`,
            );
        }

        return {
            controller,
            when: ControlLoop.#match(controller.table, controller.when),
            terms,
            branches: branches.length === 0 ? [top] : branches,
            times: new Map(terms.map((term) => [term.now.placeholder, term.now])),
            key: controller.by ?? controller.table[TABLE].key,
            fields: Predicate.fields(
                Condition.resolve(controller.when, Namespace.fields(controller.table)),
            ),
        };
    }

    /** Read the comparisons to the loop's time at the top of a condition. */
    static #termsOf(condition: Readonly<Record<string, unknown>>): TimeTerm[] {
        return Object.entries(condition).flatMap(([field, entry]) =>
            Condition.is(entry)
                ? Object.entries<unknown>(entry).flatMap(([operator, value]) =>
                      (operator === "lte" || operator === "lt") && value instanceof Now
                          ? [{ field, isInclusive: operator === "lte", now: value }]
                          : [],
                  )
                : [],
        );
    }

    /** Declare the controller deleting a table's expired rows, a page at a time. */
    static expiry(table: Table, database: DatabaseConnection): Controller {
        // delete the rows whose expiry passed, refusing a table without one
        const { expiry, key } = table[TABLE];
        if (expiry === undefined) {
            throw new TypeError(`table '${table[TABLE].name}' has no expiry column`);
        }

        // take the job's name as signals have theirs: the package's account, the table and the verb
        const { handle } = PackageName.split(table[TABLE].package.name);

        return {
            name: `${handle}.${table[TABLE].name.replaceAll("-", "_")}.expire`,
            table,
            when: { [expiry]: { lte: now } },
            by: [],
            reconcile: async (rows) => {
                // delete the page's rows still expired, in one statement
                const matches = rows.map((row) => {
                    const equalities = key.map((field) =>
                        eq(
                            table[TABLE].column(field),
                            present(row[field], `the key field '${field}'`),
                        ),
                    );

                    return and(nth(equalities, 0), ...equalities.slice(1));
                });
                const expired = lte(
                    table[TABLE].column(expiry),
                    database.state.environment.clock.now(),
                );
                const where = and(or(nth(matches, 0), ...matches.slice(1)), expired);
                await database.transaction(
                    async (transaction) => await transaction.delete(table).where(where),
                );
            },
        };
    }

    /** Report whether a job is a cursor over the log. */
    static #isCursor(controller: Job): controller is Cursor {
        return "take" in controller;
    }

    /** Report whether a job is a projection over inputs. */
    static #isProjection(job: Job): job is Projection {
        return "project" in job;
    }

    /** Report whether the log alone decides a job's keys. */
    static #isContinuable(job: Job): boolean {
        return ControlLoop.#isProjection(job)
            ? job.result === "rows"
            : !ControlLoop.#isCursor(job) &&
                  "reconcile" in job &&
                  ControlLoop.#countNows(job.when) === 0;
    }

    /** List a set's continued jobs. */
    #continuedOf(set: ControllerSet): (Controller | Projection)[] {
        return [...set.controllers, ...set.projections].filter((each) => this.#continued.has(each));
    }

    /** List the tables a job reads: its own and watched tables, or a cursor's. */
    static #tables(job: Job): readonly Table[] {
        if (ControlLoop.#isCursor(job)) {
            return job.tables;
        }
        const own = ControlLoop.#isProjection(job)
            ? job.all.map((each) => each.table)
            : [job.table];

        return [...own, ...(job.reads ?? []).map((watch) => watch.table)];
    }

    /** Count the comparisons to the loop's time anywhere in a condition. */
    static #countNows(condition: unknown): number {
        if (condition instanceof Now) {
            return 1;
        } else if (typeof condition !== "object" || condition === null) {
            return 0;
        }

        return Object.values(condition).reduce<number>(
            (count, value) => count + ControlLoop.#countNows(value),
            0,
        );
    }

    /** Compile a condition on a table for matching rows in memory. */
    static #match(table: Table, condition: Condition): Match {
        return Predicate.compile(Condition.resolve(condition, Namespace.fields(table)), table);
    }

    /** Bind the loop's time at its offsets, by placeholder name, or past every time with none. */
    #bound(compiled: Compiled, at: number | undefined): Readonly<Record<string, Scalar>> {
        if (at === undefined) {
            return Object.fromEntries([...compiled.times].map(([name, time]) => [name, time.last]));
        }

        return Object.fromEntries(
            [...compiled.times].map(([name, time]) => [
                name,
                time.at({ now: at, timeZone: "UTC" }),
            ]),
        );
    }

    /** Report whether a row matches a compiled condition with the loop's time bound. */
    #matches(compiled: Compiled, match: Match, row: Row, at: number | undefined): boolean {
        const placeholders = this.#bound(compiled, at);

        return (
            match({
                field: (name) => JsonKey.read(row, name),
                placeholder: (name) => placeholders[name] ?? Predicate.unbound(name),
                exists: () => undefined,
                search: () => undefined,
            }) === true
        );
    }

    /** Read a row's key: its key fields in JSON form, canonically. */
    static #keyOf(compiled: Compiled, row: Row): string {
        const definition = compiled.controller.table[TABLE];
        const fields = Object.fromEntries(
            compiled.key.map((field) => [
                field,
                definition.column(field).definition.toJson(row[field] ?? null),
            ]),
        );

        return canonicalize(fields);
    }

    /** Wait until the log listens to other writers' commits, failing as listening fails. */
    async #listen(signal: AbortSignal): Promise<void> {
        await untilAborted(this.database.log.listening(), signal);
        this.#isListening = !signal.aborted;
        this.#wake();
    }

    /** List the matching rows, then follow the logged tables from the loop's position. */
    async #follow(signal: AbortSignal): Promise<void> {
        // read each set's saved position
        const names = this.sets.flatMap((set) =>
            set.position === undefined ? [] : [set.position],
        );
        const saved = await this.database.log.checkpointed(names);
        for (const set of this.sets) {
            const position = set.position === undefined ? undefined : saved.get(set.position);
            if (position !== undefined) {
                this.#checkpointed.set(set, position);
            }
        }

        // continue the running sets' jobs at the first listing, else list every job
        const active = () => this.#jobs.filter((job) => !this.#inactive.has(job));
        let isFirst = true;
        while (!signal.aborted) {
            // read the position before listing
            const after = (await this.database.log.position()).sequence;
            const continued = new Set<Job>();
            const running = isFirst
                ? this.sets.filter((each) => each.activation === undefined)
                : [];
            for (const set of running) {
                if (await this.#resume(set, after, signal)) {
                    for (const job of this.#continuedOf(set)) {
                        continued.add(job);
                    }
                }
            }
            isFirst = false;
            for (const controller of active()) {
                if (!continued.has(controller) || !this.#continued.has(controller)) {
                    await this.#list(controller, "start");
                }
            }
            this.#followed = after;
            this.#selected = after;
            this.#isListed = true;
            this.#started.resolve();
            this.#wake();
            const tables = this.#watched;
            if (tables.length === 0) {
                return;
            }

            // follow the changes after the listing until stopped or asked to list again
            this.#relisting = new AbortController();
            const following = AbortSignal.any([signal, this.#relisting.signal]);
            try {
                for await (const page of this.database.log.follow({ tables, after }, following)) {
                    for (const change of page.changes) {
                        await this.#instruments.span(
                            "destack.controller.select",
                            { "db.collection.name": change.table[TABLE].sqlName },
                            () => this.#changed(change),
                            { duration: false },
                        );
                    }

                    // record the consumed sequence for idle waiters, and let other tasks run
                    this.#followed = Math.max(this.#followed, page.sequence);
                    this.#wake();
                    await this.database.state.environment.scheduler.yield();
                }
            } catch (error) {
                // list again after compaction
                if (!DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    throw error;
                }
            }
        }
    }

    /** Continue a set's jobs from where they stopped, false to list them. */
    async #resume(set: ControllerSet, until: number, signal: AbortSignal): Promise<boolean> {
        // read where the set's jobs stopped, in this process or by its saved position
        const continued = this.#continuedOf(set);
        const left = set.position === undefined ? undefined : this.#previous.get(set.position);
        const from = left?.after ?? this.#checkpointed.get(set);
        if (continued.length === 0 || from === undefined) {
            return false;
        }

        // wake them for the changes since, then for the keys the stopped loop still owed
        if (!(await this.#replay(continued, from, until, signal))) {
            return false;
        }
        for (const job of continued) {
            for (const key of left?.owed.get(job.name) ?? []) {
                this.#enqueue(job, key, this.#clock.now(), "start");
            }
        }

        return true;
    }

    /** Run a set's jobs once activated. */
    async #activate(set: ControllerSet, signal: AbortSignal): Promise<void> {
        // wait for activation
        const { activation } = set;
        if (activation === undefined) {
            return;
        }
        await activation(signal);
        await untilAborted(this.#started.promise, signal);
        if (signal.aborted) {
            return;
        }

        // mark the loop busy
        const unsettled = Symbol("activation");
        this.#unsettled.add(unsettled);
        try {
            // activate the jobs, noting the last change selected without them
            const jobs = [...set.controllers, ...set.projections, ...set.cursors];
            for (const job of jobs) {
                this.#inactive.delete(job);
            }
            const until = this.#selected;

            // continue from the position, else list
            const isResumed = await this.#resume(set, until, signal);
            for (const job of jobs) {
                if (!isResumed || !this.#continued.has(job)) {
                    await this.#list(job, "activation");
                }
            }
        } finally {
            this.#unsettled.delete(unsettled);
            this.#wake();
        }
    }

    /** Wake jobs for the changes in a range of the log, false when compacted. */
    async #replay(
        jobs: readonly (Controller | Projection)[],
        from: number,
        until: number,
        signal: AbortSignal,
    ): Promise<boolean> {
        // read the changes up to the last one selected without them
        if (until <= from) {
            return true;
        }
        const tables = [...new Set(jobs.flatMap((each) => ControlLoop.#tables(each)))];
        const reading = new AbortController();
        try {
            const selection = { tables, after: from };
            const pages = this.database.log.follow(
                selection,
                AbortSignal.any([signal, reading.signal]),
                {
                    isAdvancing: true,
                },
            );
            for await (const page of pages) {
                for (const change of page.changes.filter((each) => each.sequence <= until)) {
                    for (const job of jobs) {
                        await this.#wakeJob(job, change, this.#clock.now());
                    }
                }
                if (page.sequence >= until) {
                    break;
                }
            }

            return true;
        } catch (error) {
            // report compaction
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                return false;
            }
            throw error;
        } finally {
            reading.abort();
        }
    }

    /** Select the keys a committed change makes match, wakes or changes. */
    async #changed(change: Change): Promise<void> {
        // read the change's table and time
        const name = change.table[TABLE].sqlName;
        const at = this.#clock.now();
        this.#selected = change.sequence;

        // leave an observation to the jobs reading observations, as they alone wait for it
        const isObservation = Change.isObservation(change);

        // take a read table's change, due once the cursor's batch passed
        for (const cursor of this.#control.cursors.filter((each) => !this.#inactive.has(each))) {
            const isRead = (tables: readonly Table[]) =>
                tables.some((table) => table[TABLE].sqlName === name);
            if (isRead(cursor.tables) && (!isObservation || isRead(cursor.observed ?? []))) {
                this.#enqueue(cursor, ONE_CHECKPOINT, at + (cursor.batch ?? 0), change);
            }
        }

        // wake the active jobs
        for (const job of [...this.#control.controllers, ...this.#control.projections]) {
            if (!this.#inactive.has(job)) {
                await this.#wakeJob(job, change, at);
            }
        }
    }

    /** Select the keys a committed change wakes in a job. */
    async #wakeJob(job: Controller | Projection, change: Change, at: number): Promise<void> {
        // take the keys a projection's watched inputs' change touches
        const isObservation = Change.isObservation(change);
        if (ControlLoop.#isProjection(job)) {
            await this.#wakeWatched(job, change, isObservation, (fields) =>
                ProjectionKey.parse(fields[job.key]),
            );
        }
        // wake its own rows, then its watched tables
        else {
            this.#wakeOwn(found(this.#compiled, job), change, isObservation, at);
            await this.#wakeWatched(job, change, isObservation, (fields) => canonicalize(fields));
        }
    }

    /** Select the row a committed change of a controller's own table leaves. */
    #wakeOwn(compiled: Compiled, change: Change, isObservation: boolean, at: number): void {
        // skip other tables
        const { controller } = compiled;
        if (controller.table[TABLE].sqlName !== change.table[TABLE].sqlName) {
            return;
        }

        // tell the running key of the row before its change, then select the row after it
        //  unless an observation leaves every field the condition reads as it was
        const before = Change.before(change);
        const after = Change.after(change);
        if (before !== null) {
            this.#notify(controller, ControlLoop.#keyOf(compiled, before));
        }
        const isRead = [...compiled.fields].some(
            (field) =>
                canonicalize(before?.[field] ?? null) !== canonicalize(after?.[field] ?? null),
        );
        if (after !== null && (!isObservation || isRead)) {
            this.#select(compiled, after, at, change);
        }
    }

    /** Enqueue the keys a change of a job's watched tables reaches along their references. */
    async #wakeWatched(
        job: Controller | Projection,
        change: Change,
        isObservation: boolean,
        keyOf: (fields: KeyFields) => string,
    ): Promise<void> {
        // take the watches of the changed table
        const name = change.table[TABLE].sqlName;
        const watches = (job.reads ?? []).filter(
            (watch) =>
                watch.table[TABLE].sqlName === name &&
                (!isObservation || watch.isObserving === true),
        );
        const fields = ControlLoop.#isProjection(job)
            ? [job.key]
            : (job.by ?? job.table[TABLE].key);
        for (const watch of watches) {
            // key the watch by the projection's input on its table, else its first, or the controller's rows
            const source = ControlLoop.#isProjection(job)
                ? (job.all.find((each) => each.table === watch.table) ?? nth(job.all, 0))
                : { table: job.table, column: undefined, where: undefined };
            const { table, where: space } = source;
            const columns = source.column === undefined ? fields : [source.column];

            // list the job again once a listing watch's change reaches a row
            if (watch.isListing === true) {
                if ((await this.#walk(watch, ControlLoop.#images(watch, change))).length > 0) {
                    this.#keyWakes.add(1, {
                        "destack.controller.name": job.name,
                        "db.collection.name": name,
                    });
                    await this.#list(job, "watch");
                }
            }
            // take the keys reached
            else {
                const reached = await this.#reached(watch, change, {
                    fields,
                    columns,
                    table,
                    ...(space === undefined ? {} : { where: space }),
                });
                for (const keyFields of reached) {
                    const key = keyOf(keyFields);
                    this.#notify(job, key);
                    this.#enqueue(job, key, this.#clock.now(), change);
                }
            }
        }
    }

    /** Read the key fields a watched change reaches: its rows before and after, along the path. */
    async #reached(
        watch: Watch,
        change: Change,
        job: {
            /** The job's key fields. */
            readonly fields: readonly string[];
            /** The columns of the job's table holding them, in order. */
            readonly columns: readonly string[];
            /** The table with the job's keys. */
            readonly table: Table;
            /** The rows of the table that hold keys, every row when absent. */
            readonly where?: Condition;
        },
    ): Promise<readonly KeyFields[]> {
        // take the images the watch reads
        const { fields: keyFields, table } = job;
        const images = ControlLoop.#images(watch, change);
        let rows = images;

        // walk the path to its rows
        rows = await this.#walk(watch, rows);

        // take the job's rows whose stored condition a changed image matches
        const { matches } = watch;
        if (matches !== undefined) {
            const stored = await this.#where(table, matches.where);
            rows = stored.filter((row) => {
                const match = this.#stored(watch.table, row[matches.column]);

                return images.some((image) => ControlLoop.#isMatch(match, image));
            });
        }

        // take the values the job's columns equal
        const { columns } = job;
        const on = watch.on ?? Object.fromEntries(columns.map((column) => [column, column]));
        const matched: Row[] = [];
        for (const row of rows) {
            const values: Record<string, ColumnValue> = {};
            for (const [field, column] of Object.entries(on)) {
                const value = row[column];
                if (value !== null && value !== undefined) {
                    values[field] = value;
                }
            }
            if (Object.keys(values).length === Object.keys(on).length) {
                matched.push(values);
            }
        }

        // read the key columns from the values, else from the job's rows within its key space
        const isKeyRow = job.where === undefined || watch.table === table;
        const isKeyed = isKeyRow && columns.every((column) => Object.hasOwn(on, column));
        const keyed =
            isKeyed || matched.length === 0
                ? matched
                : await this.#equal(table, matched, job.where);
        const keys = keyed.map((row) =>
            KEY_FIELDS.parse(
                Object.fromEntries(
                    keyFields.map((field, index) => [field, row[nth(columns, index)]]),
                ),
            ),
        );

        return [...new Map(keys.map((each) => [canonicalize(each), each])).values()];
    }

    /** Compile a stored condition on a watched table once, by its JSON. */
    #stored(table: Table, value: unknown): Match {
        // reuse the condition compiled before
        const name = `${table[TABLE].sqlName} ${canonicalize(value)}`;
        const cached = this.#conditions.get(name);
        if (cached !== undefined) {
            return cached;
        }

        // compile it, starting over once the cache is full
        const match = ControlLoop.#match(table, Condition.schema.parse(value));
        if (this.#conditions.size >= STORED_CONDITIONS) {
            this.#conditions.clear();
        }
        this.#conditions.set(name, match);

        return match;
    }

    /** Walk a watch's path from some rows to the rows its relations reach. */
    async #walk(watch: Watch, images: readonly Row[]): Promise<readonly Row[]> {
        // start at the images
        let rows = images;
        let reaching: Table = watch.table;
        for (const relation of watch.path ?? []) {
            // stop once no row is left
            if (rows.length === 0) {
                return [];
            }

            // read the related rows
            const reader = new ModelQueryBuilder(this.database, reaching, this.database.relations);
            rows = await reader.related(relation, rows);
            reaching = relation.table;
        }

        return rows;
    }

    /** Read the images of a change a watch reads, none once no watched field changed. */
    static #images(watch: Watch, change: Change): readonly Row[] {
        // leave a change of no watched field
        const before = Change.before(change);
        const after = Change.after(change);
        const fields = watch.fields;
        if (
            fields !== undefined &&
            before !== null &&
            after !== null &&
            fields.every(
                (field) =>
                    canonicalize(before[field] ?? null) === canonicalize(after[field] ?? null),
            )
        ) {
            return [];
        }

        // take the images the watch's condition matches
        const where =
            watch.where === undefined ? undefined : ControlLoop.#match(watch.table, watch.where);

        return [before, after].filter(
            (image): image is Row =>
                image !== null && (where === undefined || ControlLoop.#isMatch(where, image)),
        );
    }

    /** Read a job's rows matching a condition. */
    async #where(table: Table, where: Condition | undefined): Promise<readonly Row[]> {
        // read the rows matching the condition
        const condition =
            where === undefined
                ? undefined
                : Predicate.render(
                      Condition.resolve(where, Namespace.fields(table)),
                      Predicate.bind(table, {}),
                  );

        return await this.database.select().from(table).where(condition);
    }

    /** Read a job's rows equal to some values by column, within the rows that hold keys. */
    async #equal(
        table: Table,
        values: readonly Row[],
        where: Condition | undefined,
    ): Promise<readonly Row[]> {
        // read the rows equal to any of the values
        const matches = values.map((row) => {
            const equalities = Object.entries(row).map(([field, value]) =>
                eq(table[TABLE].column(field), value),
            );

            return and(nth(equalities, 0), ...equalities.slice(1));
        });

        // keep the rows holding keys
        const holding =
            where === undefined
                ? undefined
                : Predicate.render(
                      Condition.resolve(where, Namespace.fields(table)),
                      Predicate.bind(table, {}),
                  );

        return await this.database
            .select()
            .from(table)
            .where(and(or(nth(matches, 0), ...matches.slice(1)), holding));
    }

    /** Report whether a row matches a compiled condition without the loop's time. */
    static #isMatch(match: Match, row: Row): boolean {
        return (
            match({
                field: (name) => JsonKey.read(row, name),
                placeholder: (name) => Predicate.unbound(name),
                exists: () => undefined,
                search: () => undefined,
            }) === true
        );
    }

    /** Enqueue a matching row's key, or wake the controller once its waiting row comes due. */
    #select(compiled: Compiled, row: Row, at: number, change: Change): void {
        // tell the running key its rows changed
        const { controller } = compiled;
        const key = ControlLoop.#keyOf(compiled, row);
        this.#notify(controller, key);

        // take a matching row's key, or wake at a waiting row's due time
        if (this.#matches(compiled, compiled.when, row, at)) {
            this.#enqueue(controller, key, at, change);
        } else if (
            compiled.terms.length > 0 &&
            this.#matches(compiled, compiled.when, row, undefined)
        ) {
            const due = ControlLoop.#dueOf(compiled, row);
            if (due !== undefined) {
                this.#wakeAt(controller, due);
            }
        }
    }

    /** Read when a waiting row starts matching: the earliest branch whose comparisons all hold. */
    static #dueOf(compiled: Compiled, row: Row): number | undefined {
        // read when each branch's comparisons all hold
        const dues = compiled.branches.flatMap((terms) => {
            const times = terms.map((term) => term.now.due(row[term.field], term.isInclusive));

            return terms.length === 0 || times.some((time) => time === undefined)
                ? []
                : [Math.max(...times.filter((time) => time !== undefined))];
        });

        return dues.length === 0 ? undefined : Math.min(...dues);
    }

    /** Wake a controller to list its rows again at a time, keeping an earlier wake. */
    #wakeAt(controller: Job, at: number): void {
        const current = this.#wakes.get(controller);
        if (current === undefined || at < current) {
            this.#wakes.set(controller, at);
            this.#wake();
        }
    }

    /** List a controller's matching keys and its next wake, one listing at a time. */
    #list(controller: Job, by: Listing): Promise<void> {
        // count the listing by what listed it
        const listed = { "destack.controller.name": controller.name, "destack.wake.kind": by };
        this.#listings.add(1, listed);

        // read the job's keys in a span after its listing in flight
        const listing = (this.#listing.get(controller) ?? Promise.resolve()).then(() =>
            this.#instruments.span(
                "destack.controller.list",
                listed,
                () => this.#read(controller, by),
                { duration: false },
            ),
        );
        this.#listing.set(
            controller,
            listing.catch(() => {}),
        );

        return listing;
    }

    /** List a keyless controller's one key while any of its rows matches. */
    async #firstMatch(table: Table, where: SQL | undefined): Promise<readonly Row[]> {
        const [matching] = await this.database.select().from(table).where(where).limit(1);

        return matching === undefined ? [] : [{}];
    }

    /** Read a controller's matching keys, enqueueing those not failing, and its next due row. */
    async #read(controller: Job, by: Listing): Promise<void> {
        // take a listed cursor once its batch passes
        if (ControlLoop.#isCursor(controller)) {
            this.#wakes.delete(controller);
            this.#enqueue(
                controller,
                ONE_CHECKPOINT,
                this.#clock.now() + (controller.batch ?? 0),
                by,
            );

            return;
        }

        // take every key of a projection: the distinct values of its key-defining inputs' columns
        if (ControlLoop.#isProjection(controller)) {
            const keys = new Set<string>();
            for (const { table, column, where } of controller.all) {
                const condition =
                    where === undefined
                        ? undefined
                        : Predicate.render(
                              Condition.resolve(where, Namespace.fields(table)),
                              Predicate.bind(table, {}),
                          );
                const rows = await this.database
                    .selectDistinct({ key: table[TABLE].column(column) })
                    .from(table)
                    .where(condition);
                rows.forEach((row) => keys.add(ProjectionKey.parse(row.key)));
            }

            // enqueue each key once, but the failing ones
            const failures = found(this.#failures, controller);
            for (const key of keys) {
                if (!failures.has(key)) {
                    this.#enqueue(controller, key, this.#clock.now(), by);
                }
            }

            return;
        }

        // read the matching keys at the loop's time
        const compiled = found(this.#compiled, controller);
        const { table } = controller;
        const at = this.#clock.now();
        const placeholders = this.#bound(compiled, at);
        const columns = Object.fromEntries(
            compiled.key.map((field) => [field, table[TABLE].column(field)]),
        );
        const where = Predicate.render(
            Condition.resolve(controller.when, Namespace.fields(table)),
            Predicate.bind(table, placeholders),
        );
        const rows =
            compiled.key.length === 0
                ? await this.#firstMatch(table, where)
                : await this.database.selectDistinct(columns).from(table).where(where);
        const failures = found(this.#failures, controller);
        for (const row of rows) {
            const key = ControlLoop.#keyOf(compiled, row);
            if (!failures.has(key)) {
                this.#enqueue(controller, key, at, by);
            }
        }

        // wake at the earliest row not yet due, one aggregate per time comparison
        this.#wakes.delete(controller);
        for (const term of compiled.terms) {
            const column = table[TABLE].column(term.field);
            const bound = term.now.at({ now: at, timeZone: "UTC" });
            const rest = Predicate.render(
                Condition.resolve(controller.when, Namespace.fields(table)),
                Predicate.bind(table, this.#bound(compiled, undefined)),
            );
            const [oldest] = await this.database
                .select({ value: min(column) })
                .from(table)
                .where(and(rest, term.isInclusive ? gt(column, bound) : gte(column, bound)));
            const due = term.now.due(oldest?.value, term.isInclusive);
            if (due !== undefined) {
                this.#wakeAt(controller, due);
            }
        }
    }

    /** Enqueue a cursor with changes past its checkpoint after its batch, unplaced at once. */
    async #readUntaken(cursor: Cursor): Promise<void> {
        // leave a cursor reading no table, which only a start takes
        if (cursor.tables.length === 0) {
            return;
        }

        // read the first change past the checkpoint and whether it is placed, in one statement
        const log = sql.relation(LOG);
        const checkpoint = sql.relation(LOG_CHECKPOINT);
        const tables = sql.join(
            cursor.tables.map((table) => sql`${table[TABLE].sqlName}`),
            sql.raw(", "),
        );
        const [row] = await this.database.all(sql`
            SELECT (
                SELECT min(entry.changed_at) FROM ${log} AS entry
                WHERE entry."table" IN (${tables})
                    AND entry.sequence > coalesce(
                        (SELECT place.sequence FROM ${checkpoint} AS place WHERE place.name = ${cursor.name}),
                        -1
                    )
            ) AS first,
            (SELECT count(*) FROM ${checkpoint} AS place WHERE place.name = ${cursor.name}) AS placed
        `);

        // take an unplaced cursor at once, and one with changes once its first change's batch passed
        const isPlaced = LogColumn.integer(row?.["placed"]) > 0;
        const first = LogColumn.nullableInteger(row?.["first"]);
        if (!isPlaced) {
            this.#enqueue(cursor, ONE_CHECKPOINT, this.#clock.now(), "page");
        } else if (first !== null) {
            this.#enqueue(cursor, ONE_CHECKPOINT, first + (cursor.batch ?? 0), "page");
        }
    }

    /** Wake the controllers of unlogged tables once per batch of commits, as a work queue does. */
    async #listUnlogged(signal: AbortSignal): Promise<void> {
        // find the controllers reading or watching unlogged tables
        const unlogged = new Map(
            this.#jobs.map((controller) => [
                controller,
                ControlLoop.#tables(controller)
                    .filter((table) => table[TABLE].retention === "none")
                    .map((table) => table[TABLE].sqlName),
            ]),
        );
        if (![...unlogged.values()].some((tables) => tables.length > 0)) {
            return;
        }
        await this.database.log.waitUntil((committed) => {
            // wake each controller
            const at = this.#clock.now();
            for (const controller of this.#jobs.filter((job) => !this.#inactive.has(job))) {
                if (found(unlogged, controller).some((table) => committed.has(table))) {
                    this.#wakeAt(controller, at);
                }
            }

            return Promise.resolve(false);
        }, signal);
    }

    /** Mark a key due by a change or another wake. */
    #enqueue(controller: Job, key: string, at: number, by: Change | Exclude<Wake, "change">): void {
        // find the due key, new without a time yet
        const due = found(this.#due, controller);
        const known = due.get(key);
        const entry: DueKey = known ?? { at: Infinity, wake: "change", links: [] };
        due.set(key, entry);

        // take the earliest time and what set it, counting a key a change made due or due sooner
        if (at < entry.at) {
            entry.at = at;
            entry.wake = typeof by === "string" ? by : "change";
            this.#queue.push({ controller, key, at });
            if (typeof by !== "string") {
                this.#keyWakes.add(1, {
                    "destack.controller.name": controller.name,
                    "db.collection.name": by.table[TABLE].sqlName,
                });
            }
        }

        // link the key's pass to the span of a change's transaction, once
        const span =
            typeof by === "string" || by.transaction === null
                ? undefined
                : this.database.state.transactionSpans.get(by.transaction);
        const isLinked = entry.links.some((link) => link.context.spanId === span?.spanId);
        if (typeof by !== "string" && span !== undefined && !isLinked) {
            if (entry.links.length < LINK_LIMIT) {
                const attributes = { "db.collection.name": by.table[TABLE].sqlName };
                entry.links.push({ context: span, attributes });
            }
        }
        this.#wake();
    }

    /** Tell a running key that its rows changed. */
    #notify(controller: Job, key: string): void {
        for (const resolve of this.#changes.get(controller)?.get(key)?.splice(0) ?? []) {
            resolve();
        }
    }

    /** Report whether the follow consumed every watched change, moving its cursor to the head. */
    async #isFollowed(): Promise<boolean> {
        // take a loop without logged tables as followed
        if (this.#watched.length === 0) {
            return true;
        }

        // read one watched change past the cursor, for the follow running as the read starts
        const relisting = this.#relisting;
        try {
            const page = await this.database.log.next({
                tables: this.#watched,
                after: this.#followed,
                limit: 1,
            });
            const isFollowed = page.changes.length === 0;
            if (isFollowed) {
                this.#followed = Math.max(this.#followed, page.sequence);
            }

            return isFollowed;
        } catch (error) {
            // ask that follow to list again behind a compaction, a later one having listed
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                relisting.abort();

                return false;
            }
            throw error;
        }
    }

    /** Start due keys and wakes, and sleep until more are due. */
    async #work(signal: AbortSignal): Promise<void> {
        // start due keys until stopped
        while (!signal.aborted) {
            // list the controllers whose earliest waiting row came due
            this.#woken = new AbortController();
            const at = this.#clock.now();
            const woken = [...this.#wakes].filter(([, wake]) => wake <= at);
            if (woken.length > 0) {
                await Promise.all(woken.map(([controller]) => this.#list(controller, "time")));
                continue;
            }

            // take the earliest runnable key
            const { runnable, due, skipped } = this.#take(at);
            const wake = this.#nextWake();
            const next = earliest([due, wake]);

            // start it, holding no lock meanwhile
            if (runnable !== undefined) {
                this.#start(runnable);

                // set the wake-up due while the key runs
                await this.#schedule(this.#busy);

                // let other tasks run before the next key
                await this.database.state.environment.scheduler.yield();
            }
            // set the wake-up due while keys run, or at the next key or wake
            else {
                await this.#schedule(this.#busy ?? earliest([next, skipped]));

                // write what the cursors deferred and the position once nothing runs
                if (this.#unsettled.size === 0 && skipped === undefined) {
                    await this.#settleCursors();

                    // write the positions due once the follow read every change
                    const unsaved = this.#unsaved(
                        this.sets.filter((set) => this.#isSettled(set)),
                        this.#positionInterval,
                    );
                    if (
                        unsaved.length > 0 &&
                        this.#isListed &&
                        this.#isListening &&
                        (await this.#isFollowed()) &&
                        !this.#woken.signal.aborted
                    ) {
                        await this.#settlePositions(unsaved);
                    }
                }

                // settle idle waiters once every key and change is settled
                if (
                    this.#idle.length > 0 &&
                    this.#isListed &&
                    this.#unsettled.size === 0 &&
                    skipped === undefined &&
                    this.#isListening &&
                    (await this.#isFollowed()) &&
                    !this.#woken.signal.aborted
                ) {
                    for (const waiter of this.#idle.splice(0)) {
                        waiter.resolve();
                    }
                }

                // sleep until the next key or wake is due
                await this.#sleep(next === undefined ? undefined : Math.max(0, next - at), signal);
            }
        }

        // stop and wait for running reconciliations, refusing their callers as unavailable
        const stopped = DatabaseError.of(
            "CONTROL_UNAVAILABLE",
            "the control loop is unavailable: stopping",
        );
        for (const running of this.#running.values()) {
            for (const stop of running.values()) {
                stop.abort(stopped);
            }
        }

        // fail with the keys still running past the deadline
        const waited = new AbortController();
        const isStopped = await Promise.race([
            Promise.all(this.#reconciling).then(() => true),
            this.#clock.sleep(STOP_MILLISECONDS, waited.signal).then(
                () => false,
                () => true,
            ),
        ]);
        waited.abort();
        if (!isStopped) {
            const keys = this.#runningKeys().map((key) => `'${key}'`);
            throw DatabaseError.of(
                "CONTROL_BROKEN",
                `control loop of '${this.database.state.name}' is broken: '${keys.join(", ")}' still ran ${STOP_MILLISECONDS} ms after it stopped`,
            );
        }
    }

    /** List the running keys, each after its controller's name. */
    #runningKeys(): string[] {
        return [...this.#running].flatMap(([controller, keyed]) =>
            [...keyed.keys()].map((key) => `${controller.name} ${key}`),
        );
    }

    /** Write what the cursors deferred, each in turn. */
    async #settleCursors(): Promise<void> {
        for (const cursor of this.#control.cursors) {
            await cursor.settle?.();
        }
    }

    /** Report whether a set's continued jobs owe no key a pass. */
    #isSettled(set: ControllerSet): boolean {
        return this.#continuedOf(set).every(
            (job) =>
                !this.#inactive.has(job) &&
                found(this.#due, job).size === 0 &&
                found(this.#running, job).size === 0 &&
                found(this.#failures, job).size === 0 &&
                (this.#waiting.get(job)?.size ?? 0) === 0,
        );
    }

    /** Note what the loop leaves once stopped: the settled sets, and the keys the others owe. */
    #leave(): void {
        // leave nothing before the first listing, as no key is known yet
        if (!this.#isListed) {
            this.#handover = this.#previous;

            return;
        }

        // leave each active set's owed keys, and a set never activated as the loop received it
        const left = new Map<string, Handover>();
        for (const set of this.sets) {
            const { position } = set;
            const continued = this.#continuedOf(set);
            const received = position === undefined ? undefined : this.#previous.get(position);
            if (position === undefined) {
                continue;
            } else if (continued.some((each) => this.#inactive.has(each))) {
                if (received !== undefined) {
                    left.set(position, received);
                }
                continue;
            }
            const owed = new Map(
                continued.map((job) => [
                    job.name,
                    [
                        ...new Set([
                            ...found(this.#due, job).keys(),
                            ...found(this.#running, job).keys(),
                            ...found(this.#failures, job).keys(),
                            ...(this.#waiting.get(job) ?? []),
                        ]),
                    ],
                ]),
            );
            left.set(position, { after: this.#selected, owed });
        }
        this.#handover = left;
        this.#settledAtStop = this.sets.filter((set) => this.#isSettled(set));
    }

    /** Select the sets whose position moved and was last written an interval ago or never. */
    #unsaved(sets: readonly ControllerSet[], interval: number): ControllerSet[] {
        return sets.filter((set) => {
            const written = this.#written.get(set);

            return (
                set.position !== undefined &&
                this.#continuedOf(set).length > 0 &&
                this.#followed !== this.#checkpointed.get(set) &&
                (written === undefined || this.#clock.now() - written >= interval)
            );
        });
    }

    /** Write the positions of sets that owe nothing in one statement. */
    async #settlePositions(sets: readonly ControllerSet[]): Promise<void> {
        // read the position and the sets settled at it together, as a change may wake a key meanwhile
        const after = this.#followed;
        const settled = sets.filter((set) => this.#isSettled(set));

        // leave each position to the instance leading every job it covers
        const cursors: { readonly set: ControllerSet; readonly cursor: LogCursor }[] = [];
        for (const set of settled) {
            const continued = this.#continuedOf(set);
            const leading = await Promise.all(
                continued.map(async (each) => (await this.#leading.get(each)) ?? true),
            );
            if (set.position !== undefined && leading.every((isLeading) => isLeading)) {
                const tables = [...new Set(continued.flatMap((each) => ControlLoop.#tables(each)))];
                cursors.push({ set, cursor: { name: set.position, tables } });
            }
        }

        // move them forward, holding their changes for a stopped loop
        const expiresAt = this.#clock.now() + POSITION_HOLD_MILLISECONDS;
        await this.database.log.forward(
            cursors.map((each) => each.cursor),
            after,
            expiresAt,
        );
        for (const { set } of cursors) {
            this.#checkpointed.set(set, after);
            this.#written.set(set, this.#clock.now());
        }
    }

    /** Read the earliest wake of any controller, absent for none. */
    #nextWake(): number | undefined {
        return earliest([...this.#wakes.values()]);
    }

    /** Take the earliest runnable key, or the next due time. */
    #take(at: number): {
        readonly runnable?: Pass;
        readonly due?: number;
        readonly skipped?: number;
    } {
        // skip running keys and keys of a full controller
        const skipped: Due[] = [];
        let taken: { readonly runnable?: Pass; readonly due?: number; readonly skipped?: number } =
            {};
        for (let next = this.#next(); next !== undefined; next = this.#next()) {
            const running = found(this.#running, next.controller);
            const limit = ControlLoop.#isCursor(next.controller)
                ? 1
                : (next.controller.concurrency ?? 1);
            const isFull = running.size >= limit;
            if (next.at > at) {
                taken = { due: next.at };
                break;
            } else if (isFull || running.has(next.key)) {
                this.#queue.pop();
                skipped.push(next);
            } else {
                this.#queue.pop();
                const due = found(this.#due, next.controller);
                const { wake, links } = found(due, next.key);
                due.delete(next.key);
                taken = { runnable: { ...next, wake, links } };
                break;
            }
        }

        // queue the skipped keys again
        for (const entry of skipped) {
            this.#queue.push(entry);
        }

        // find the earliest skipped key
        const [first] = skipped;

        return first === undefined || taken.runnable !== undefined
            ? taken
            : { ...taken, skipped: first.at };
    }

    /** Start a reconciliation or follow of a key. */
    #start(work: Pass): void {
        // count the key's passes at this instant, starting over once the clock moves
        const at = this.#clock.now();
        if (at !== this.#instant) {
            this.#instant = at;
            this.#passes.clear();
        }
        const name = `${work.controller.name} ${work.key}`;
        const passes = (this.#passes.get(name) ?? 0) + 1;
        this.#passes.set(name, passes);

        // fail a key that keeps passing without the clock moving, which no convergence needs
        if (passes > LIVELOCK_PASSES) {
            this.#failing.abort(
                DatabaseError.of(
                    "CONTROL_BROKEN",
                    `control loop of '${this.database.state.name}' is broken: '${name}' passed ${LIVELOCK_PASSES} times without the clock moving`,
                ),
            );

            return;
        }

        // mark the key running with the controller aborting it
        const running = found(this.#running, work.controller);
        const stop = new AbortController();
        running.set(work.key, stop);
        this.#busy ??= work.at;

        // keep the key unsettled until it returns, or a follow until it syncs
        const unsettled = Symbol(work.key);
        this.#unsettled.add(unsettled);
        const settle = () => {
            if (this.#unsettled.delete(unsettled)) {
                this.#wake();
            }
        };
        const reconciling = this.#reconcile(work, stop, settle).finally(() => {
            // log a key ending during a stop
            if (this.#isStopping) {
                this.#instruments.log.info("destack.controller.key.stopped", {
                    "db.namespace": this.database.state.name,
                    "destack.controller.name": work.controller.name,
                    "destack.key": work.key,
                });
            }

            // free the key and its change waiters, settling it
            running.delete(work.key);
            this.#changes.get(work.controller)?.delete(work.key);
            settle();

            // release the wake-up after the last reconciliation
            this.#reconciling.delete(reconciling);
            if (this.#reconciling.size === 0) {
                this.#busy = undefined;
            }

            // look for more work
            this.#wake();
        });
        this.#reconciling.add(reconciling);
    }

    /** Read a key's matching rows at the loop's time. */
    async #rows(compiled: Compiled, key: string): Promise<Select<Table>[]> {
        // match the rows of the key's fields at the loop's time
        const { table } = compiled.controller;
        const fields = KEY_FIELDS.parse(JSON.parse(key));
        const placeholders = this.#bound(compiled, this.#clock.now());
        const condition: Condition = {
            AND: [compiled.controller.when, Condition.equal(fields)],
        };
        const where = Predicate.render(
            Condition.resolve(condition, Namespace.fields(table)),
            Predicate.bind(table, placeholders),
        );

        return this.database.select().from(table).where(where).limit(KEY_ROWS);
    }

    /** Run a job's pass over a key in its span, recording its lock wait, duration and failure. */
    #pass(
        work: Pass,
        queued: number,
        failed: (error: unknown) => void,
        run: () => Promise<void>,
    ): Promise<void> {
        // record how long the pass waited for the key's lock
        const attributes = ControlLoop.#attributes(work);
        this.#waits.record((this.#monotonic.now() - queued) / MILLISECONDS_PER_SECOND, attributes);

        // run it in its span, timing a reconcile or a take, as a follow lasts until stopped
        const isFollow = attributes["destack.controller.kind"] === "follow";
        const woken = { ...attributes, "destack.wake.kind": work.wake };

        // start the pass with no span active, linked to the changes that made its key due
        const { telemetry } = this.database.state.environment;

        return Telemetry.detach(telemetry, () =>
            this.#instruments.span(
                "destack.controller.pass",
                { ...woken, "destack.key": work.key },
                async () => {
                    // run a follow's body with no span active, taking a failure within the span
                    try {
                        await (isFollow ? Telemetry.detach(telemetry, () => run()) : run());
                    } catch (error) {
                        failed(error);
                        throw error;
                    }
                },
                { duration: isFollow ? false : { attributes: woken }, links: work.links },
            ),
        );
    }

    /** Wrap a follow's report of catching up, recording how long it took to catch up once. */
    #caughtUp(work: Due, synced: () => void): () => void {
        // time the follow from its start
        const started = this.#monotonic.now();
        let isCaughtUp = false;

        return () => {
            // record the first catch-up, then report it
            if (!isCaughtUp) {
                isCaughtUp = true;
                const seconds = (this.#monotonic.now() - started) / MILLISECONDS_PER_SECOND;
                this.#catchUps.record(seconds, ControlLoop.#attributes(work));
            }
            synced();
        };
    }

    /** Name a job and its kind as its signals' attributes. */
    static #attributes(work: Due): {
        readonly "destack.controller.name": string;
        readonly "destack.controller.kind": "reconcile" | "follow" | "project" | "take";
    } {
        const { controller } = work;
        const kind = ControlLoop.#isCursor(controller)
            ? "take"
            : ControlLoop.#isProjection(controller)
              ? "project"
              : "follow" in controller
                ? "follow"
                : "reconcile";

        return { "destack.controller.name": controller.name, "destack.controller.kind": kind };
    }

    /** Reconcile or follow one key's matching rows, retrying failures. */
    async #reconcile(work: Pass, stop: AbortController, synced: () => void): Promise<void> {
        // read the key's failures and the loop's stop
        const { controller, key } = work;
        const failures = found(this.#failures, controller);
        const stopped = stop.signal;

        // report a pass's failure within its span, unless the loop stopped it
        let reported: unknown;
        const report = (error: unknown) => {
            if (!stopped.aborted) {
                this.#report(work, error);
                reported = error;
            }
        };

        // reconcile under the lock
        try {
            const queued = this.#monotonic.now();
            await this.#locked(work, stopped, (reconciliation) =>
                this.#pass(work, queued, report, async () => {
                    // take a cursor's changes, then again while changes remain past its checkpoint
                    if (ControlLoop.#isCursor(controller)) {
                        await controller.take(reconciliation);
                        if (controller.isClaimed === true) {
                            await this.#readUntaken(controller);
                        }

                        return;
                    }

                    // project a projection's key from its inputs as they are now
                    if (ControlLoop.#isProjection(controller)) {
                        await controller.project(key, reconciliation);

                        return;
                    }

                    // leave a key without matching rows
                    const compiled = found(this.#compiled, controller);
                    const rows = await this.#rows(compiled, key);
                    if (rows.length === 0) {
                        return;
                    }

                    // follow until stopped or the key stops matching, reporting once caught up
                    if ("follow" in controller) {
                        const ended = new AbortController();
                        const watched = {
                            ...reconciliation,
                            signal: AbortSignal.any([reconciliation.signal, ended.signal]),
                        };
                        const watching = this.#stopWhenSettled(compiled, key, watched, stop);
                        try {
                            const caughtUp = this.#caughtUp(work, synced);
                            await controller.follow(rows, {
                                ...reconciliation,
                                synced: caughtUp,
                            });
                        } finally {
                            ended.abort();
                            await watching.catch(() => undefined);
                        }
                        if (!reconciliation.signal.aborted) {
                            throw DatabaseError.of(
                                "FOLLOW_BROKEN",
                                `'${controller.name}' stopped following '${key}' without an abort`,
                            );
                        }

                        return;
                    }

                    // reconcile the rows, logging a slow pass
                    const slow = this.#clock.setTimeout(() => {
                        this.#instruments.log.warn("destack.controller.pass.slow", {
                            "db.namespace": this.database.state.name,
                            "destack.controller.name": controller.name,
                            "destack.key": key,
                        });
                    }, SLOW_PASS_MILLISECONDS);
                    try {
                        await controller.reconcile(rows, reconciliation);
                    } finally {
                        this.#clock.clearTimeout(slow);
                    }

                    // take the key's next page of matching rows after a full one
                    if (rows.length === KEY_ROWS) {
                        this.#enqueue(controller, key, this.#clock.now(), "page");
                    }
                }),
            );
            failures.delete(key);
            this.#transient.get(controller)?.delete(key);
        }
        // end a reconciliation the loop stopped without a failure
        catch (error) {
            if (stopped.aborted) {
                failures.delete(key);

                return;
            }

            // report a failure outside the pass, such as taking the key's lock
            if (error !== reported) {
                this.#report(work, error);
            }

            // retry when the failure asks, else on backoff, leaving a declared refusal to the key's next change
            const { count: failed, failure } = found(failures, key);
            if (!Failure.isRefusal(error)) {
                // retry a first lost race at once, as the winning commit is in, and back off from the second
                const isLostRace =
                    failed === 1 && ErrorCondition.find(failure.reason) === "CONFLICT";
                const drawn = RetryPolicy.draw(`${controller.name} ${key} ${failed}`);
                const interval =
                    Failure.retryAfter(failure) ??
                    (isLostRace ? 0 : RetryPolicy.interval(this.#retry, failed, () => drawn));
                this.#enqueue(controller, key, this.#clock.now() + interval, "retry");
            }
        }
    }

    /** Stop a follow once a change leaves its key without matching rows. */
    async #stopWhenSettled(
        compiled: Compiled,
        key: string,
        reconciliation: Reconciliation,
        stop: AbortController,
    ): Promise<void> {
        while (!reconciliation.signal.aborted) {
            await untilAborted(reconciliation.changed(), reconciliation.signal);
            if (reconciliation.signal.aborted) {
                return;
            }
            const rows = await this.#rows(compiled, key);
            if (rows.length === 0) {
                stop.abort(new Error(`'${compiled.controller.name}' no longer matches '${key}'`));

                return;
            }
        }
    }

    /** Settle an idle waiter of the stopped loop, failing it with a controller's failure. */
    #settleIdle(waiter: PromiseWithResolvers<void>): void {
        if (this.#failing.signal.aborted) {
            waiter.reject(this.#failing.signal.reason);
        } else {
            waiter.resolve();
        }
    }

    /** Record a key's failure, capturing it once, and a transient one once it persists. */
    #report(work: Due, error: unknown): void {
        // compare it with the key's reported failure
        const { controller, key } = work;
        const failures = found(this.#failures, controller);
        const previous = failures.get(key);
        const failure = Failure.of(error);
        const failed = (previous?.count ?? 0) + 1;
        const isRepeated =
            previous?.isReported === true &&
            previous.failure.domain === failure.domain &&
            previous.failure.reason === failure.reason &&
            previous.failure.message === failure.message;

        // capture a new one due a report, in the pass's span when it failed in one
        const isReported = !isRepeated && this.#recordFailure(work, failure, failed);
        if (isReported) {
            this.#capture(controller, key, error);
        }
        failures.set(key, { count: failed, failure, isReported: isRepeated || isReported });
    }

    /** Capture a failed reconciliation with its controller and key, as escaping the loop. */
    #capture(controller: Job, key: string, error: unknown): void {
        this.#instruments.captureException(error, {
            isEscaped: true,
            tags: { controller: controller.name },
            attributes: { "destack.key": key },
        });
    }

    /** Record when a key's transient failures began, answering whether one is due a report. */
    #recordFailure(work: Due, failure: Failure, attempts: number): boolean {
        // report a lasting failure at once
        const at = this.#clock.now();
        const since = this.#transient.get(work.controller) ?? new Map<string, number>();
        this.#transient.set(work.controller, since);
        if (!Failure.isTransient(failure)) {
            since.delete(work.key);

            return true;
        }

        // report a transient failure once it lasted past the window over several attempts
        const first = since.get(work.key) ?? at;
        since.set(work.key, first);

        return at - first >= this.#transientFor && attempts >= TRANSIENT_REPORT_ATTEMPTS;
    }

    /** Reconcile a key while the loop leads its controller. */
    async #locked(
        work: Due,
        stopped: AbortSignal,
        reconcile: (reconciliation: Reconciliation) => Promise<void>,
    ): Promise<void> {
        // wait for the key's changes while it reconciles
        const changed = () => {
            // add a waiter the key's next change resolves
            const waiting = this.#changes.get(work.controller) ?? new Map<string, (() => void)[]>();
            this.#changes.set(work.controller, waiting);
            const { promise, resolve } = Promise.withResolvers<void>();
            waiting.set(work.key, [...(waiting.get(work.key) ?? []), resolve]);

            return promise;
        };

        // reconcile without a lock
        const holder = this.#holder;
        if (holder === undefined) {
            return reconcile({ key: work.key, signal: stopped, changed });
        }

        // lead the controller, its keys sharing one take of its lock, counting the releases since
        const { controller, key } = work;
        const releases = this.#releases;
        let leading = this.#leading.get(controller);
        if (leading === undefined) {
            leading = holder.take(ControlLoop.#lockName(controller));
            this.#leading.set(controller, leading);
        }

        // run the key once the loop leads, else after another holder releases
        if (!(await leading)) {
            if (this.#leading.get(controller) === leading) {
                this.#leading.delete(controller);
            }
            // wait for the next release
            if (this.#releases === releases) {
                const waiting = this.#waiting.get(controller) ?? new Set();
                this.#waiting.set(controller, waiting.add(key));
            }
            // take the lock again at once after a release during the take
            else {
                this.#enqueue(controller, key, this.#clock.now(), "release");
            }

            return undefined;
        }

        return reconcile({ key: work.key, signal: stopped, changed });
    }

    /** Schedule the host's wake-up at the earliest due time, once per change. */
    async #schedule(due: number | undefined): Promise<void> {
        // leave an unchanged wake-up
        const alarm = this.#alarm;
        if (alarm === undefined || due === this.#alarmed) {
            return;
        }

        // move the wake-up or clear it once nothing is due
        this.#alarmed = due;
        await (due === undefined ? alarm.deleteAlarm() : alarm.setAlarm(due));
    }

    /** Find the earliest due key. */
    #next(): Due | undefined {
        for (let next = this.#queue.peek(); next !== undefined; next = this.#queue.peek()) {
            if (found(this.#due, next.controller).get(next.key)?.at === next.at) {
                return next;
            }
            this.#queue.pop();
        }

        return undefined;
    }

    /** Wake the worker for work that arrived, at once when it sleeps or after its current look. */
    #wake(): void {
        this.#woken.abort();
    }

    /** Sleep for a delay or until woken. */
    async #sleep(delay: number | undefined, signal: AbortSignal): Promise<void> {
        // wake at the clock's due time, or on work or stop
        const waking = AbortSignal.any([signal, this.#woken.signal]);
        try {
            await (delay === undefined ? waitAborted(waking) : this.#clock.sleep(delay, waking));
        } catch (error) {
            // end the sleep on a wake or a stop
            if (!waking.aborted) {
                throw error;
            }
        }
    }

    /** Run every waiting key again. */
    #requeueWaiting(): void {
        this.#releases += 1;
        for (const [controller, keys] of this.#waiting) {
            for (const key of keys) {
                this.#enqueue(controller, key, this.#clock.now(), "release");
            }
            keys.clear();
        }
    }

    /** Read the lock name of a controller. */
    static #lockName(controller: Job): string {
        return `controller:${controller.name}`;
    }
}

/** Take the earliest of some times, absent for none. */
function earliest(times: readonly (number | undefined)[]): number | undefined {
    const known = times.filter((time) => time !== undefined);

    return known.length === 0 ? undefined : Math.min(...known);
}

/** One key due at a time. */
interface Due {
    /** The controller or cursor working on the key. */
    readonly controller: Job;
    /** The key. */
    readonly key: string;
    /** The time the key is due at, in UTC epoch milliseconds. */
    readonly at: number;
}

/** One pass of a job over a key taken from the due keys, with what made the key due. */
interface Pass extends Due {
    /** What set the time the key was due at. */
    readonly wake: Wake;
    /** The spans of the transactions whose changes made the key due. */
    readonly links: readonly Link[];
}

/** Due keys in a binary min-heap by due time. */
class DueQueue {
    /** The heap. */
    readonly #heap: Due[] = [];

    /** Read the earliest entry. */
    peek(): Due | undefined {
        return this.#heap[0];
    }

    /** Add an entry. */
    push(entry: Due): void {
        // sift the entry up
        const heap = this.#heap;
        heap.push(entry);
        let index = heap.length - 1;
        while (index > 0) {
            const parent = (index - 1) >> 1;
            const above = nth(heap, parent);
            const below = nth(heap, index);
            if (above.at <= below.at) {
                break;
            }
            [heap[parent], heap[index]] = [below, above];
            index = parent;
        }
    }

    /** Remove the earliest entry. */
    pop(): Due | undefined {
        // move the last entry to the root
        const heap = this.#heap;
        const first = heap[0];
        const last = heap.pop();
        if (heap.length === 0 || last === undefined) {
            return first;
        }
        heap[0] = last;

        // sift it down
        let index = 0;
        while (true) {
            const left = 2 * index + 1;
            const right = left + 1;
            let smallest = index;
            if (left < heap.length && nth(heap, left).at < nth(heap, smallest).at) {
                smallest = left;
            }
            if (right < heap.length && nth(heap, right).at < nth(heap, smallest).at) {
                smallest = right;
            }
            if (smallest === index) {
                return first;
            }
            [heap[smallest], heap[index]] = [nth(heap, index), nth(heap, smallest)];
            index = smallest;
        }
    }
}
