import type { DatabaseConnection } from "../database/index.ts";
import { DatabaseError } from "../error/index.ts";
import { LockHolder } from "../limit/index.ts";
import type { Tracker } from "../tracker/index.ts";
import { Change, LogColumn, type Watermark } from "../log/index.ts";
import type { Checkpoint, LogCursor } from "../log/log.ts";
import { LOG, LOG_CHECKPOINT } from "../log/schema.ts";
import { and, eq, gt, gte, lte, min, or, type SQL, sql } from "../sql/index.ts";
import { now, Now } from "../query/now.ts";
import {
    Condition,
    type Match,
    ModelQueryBuilder,
    Namespace,
    JsonKey,
    type JsonKeyOf,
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
import { canonicalize, found, JsonValue, nth, present, schema, Uuid } from "@destack/schema";
import { type Link, TelemetryScope } from "@destack/telemetry";
import { PackageName } from "@destack/package";
import { Failure } from "@destack/error";
import {
    Clock,
    Notify,
    RetryPolicy,
    TaskGroup,
    Telemetry,
    abortable,
    waitAborted,
    type Environment,
    LASTING_FAILURE_MILLISECONDS,
    Outage,
} from "@destack/environment";
import type { Alarm } from "./alarm.ts";

/** The milliseconds in a second, as OpenTelemetry records durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The tracker topic a loop announces releasing its locks on. */
const RELEASED_TOPIC = "control/released";

/** The lock names a release broadcast lists. */
const RELEASED_LOCKS = schema.array(schema.string());

/** The retry of a failed reconciliation, doubling from a second up to 5 minutes. */
const RETRY = RetryPolicy.of({ maximumInterval: 5 * 60_000 });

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
type Listing = "start" | "activation" | "update" | "watch" | "time";

/** A due key: when it is due, what made it so, and the spans of the transactions that did. */
interface DueKey {
    /** The time the key is due at, in UTC epoch milliseconds. */
    at: number;
    /** What set the time the key is due at. */
    wake: Wake;
    /** The spans of the transactions whose changes made it due. */
    readonly links: Link[];
    /** The transactions that made it due. */
    readonly transactions: Set<string>;
    /** The changes that made it due. */
    changes: number;
}

/** The most matching rows one reconciliation takes: 1,000 rows of about 0.5 KB, half a megabyte. */
const KEY_ROWS = 1000;

/** The fields of a key, as its canonical JSON text has them. */
const KEY_FIELDS = schema.record(schema.string(), Scalar);

/** A projection's key, its key field's value as text. */
const ProjectionKey = schema.union([schema.string(), schema.number()]).transform(String);

/** The most compiled stored conditions a loop keeps: 10,000 at about 1 KB each, about 10 MB. */
const STORED_CONDITIONS = 10_000;

/** The most due keys of a checkpoint: 1,000 keys of about 40 bytes, 40 KB a write. */
const MAX_DUE_KEYS = 1000;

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
        /** Read the stored conditions of a job's row on the watched table, matching any. */
        readonly conditions: (row: Row) => readonly unknown[];
        /** The job's rows that count, every row when absent. */
        readonly where?: Condition;
    };
    /** Whether a change reaching a row lists the job again instead of waking keys. */
    readonly isListing?: boolean;
    /** The changed rows that wake keys, every row when absent. */
    readonly where?: Condition;
    /** The fields or JSON keys the job reads, whose changes wake keys. */
    readonly fields: readonly ((keyof RowImage<Watched> & string) | JsonKeyOf<RowImage<Watched>>)[];
    /** Whether observations of its rows wake keys too, as an owner waits for what it owns. */
    readonly isObserving?: boolean;
    /** Whether matching rows leave out the job's rows they reach, such as unsent records. */
    readonly isBlocking?: boolean;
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
    /** The version of the inputs it reads beyond its tables, which wakes it once it changes. */
    readonly version?: string;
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
    /** When it takes its untaken changes, at once by default. */
    readonly batch?: CursorBatch;
    /** How often it runs without changes too, in ms, while the host is awake. */
    readonly interval?: number;
    /** The version of the inputs it reads beyond its tables, which wakes it once it changes. */
    readonly version?: string;
    /** Take the changes past its checkpoint, or answer the later time to take them at, in ms. */
    readonly take: (reconciliation: Reconciliation) => Promise<number | void>;
    /** Write what it deferred once the loop goes idle or stops, such as its checkpoint. */
    readonly settle?: () => Promise<void>;
}

/** When a cursor takes its untaken changes: once the first is old enough or enough wait. */
export interface CursorBatch {
    /** How long its first untaken change waits before it is taken, in ms. */
    readonly age: number;
    /** How many untaken changes it takes at once, before their age, unbounded by default. */
    readonly size?: number;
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

/** What a set declares a job as: a controller, a projection or a cursor. */
type JobDefinition = Controller | Projection | Cursor;

/** What wakes a job, apart from its work: the tables and the names it reads. */
export type JobTrigger =
    | Pick<Controller, "name" | "table" | "when" | "by" | "reads">
    | Pick<Projection, "name" | "key" | "reads" | "all">;

/** One running reconciliation of a key. */
export interface Reconciliation {
    /** The key worked on: a projection's key value, else the grouping fields as canonical JSON. */
    readonly key: string;
    /** Abort once the loop stops or the key's rows no longer match. */
    readonly signal: AbortSignal;
    /** Wait for the key's rows to change again while it reconciles. */
    readonly changed: () => Promise<void>;
    /** The watermarks the key's writes follow. */
    readonly after: readonly Watermark[];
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
    /** The job running the controller. */
    readonly job: Job;
    /** The declared controller. */
    readonly controller: Controller;
    /** The condition, resolved once against the table's fields for SQL rendering. */
    readonly resolved: Predicate;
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
    /** Tables confirmed empty at a commit version, avoiding repeated scans of empty tables. */
    readonly #emptyTables = new Map<string, number>();
    /** The job sets, each with its jobs. */
    #sets = new Map<ControllerSet, readonly Job[]>();
    /** Settles after the first listing. */
    readonly #started = Promise.withResolvers<void>();
    /** Every set's jobs as one list. */
    #jobs: readonly Job[] = [];
    /** The loop's spans and captures, on the database's telemetry. */
    readonly #instruments: TelemetryScope;
    /** The pass waits, catch-ups, key wakes and listings, by the jobs' names. */
    #metrics;
    /** The host clock the waits and catch-ups read. */
    readonly #monotonic: Environment["telemetry"]["monotonic"];
    /** How a transiently failed key retries. */
    readonly #retry: RetryPolicy;
    /** Whether the loop is stopping. */
    #isStopping = false;
    /** Monotonic enqueue sequence for deterministic tie-breaking across jobs. */
    #order = 0;
    /** The instant the pass counts are for. */
    #instant = -Infinity;
    /** The wakes of each key's passes at that instant since its progress, by controller and key. */
    readonly #passes = new Map<string, Wake[]>();
    /** The running reconciliations and follows. */
    readonly #reconciling = new Set<Promise<void>>();
    /** The running keys not settled yet, a follow settling once synced. */
    readonly #unsettled = new Set<symbol>();
    /** The tracker whose instance locks each key, when other connections share the database. */
    readonly #tracker?: Tracker;
    /** The holder of the controllers' locks, when other connections share the database. */
    readonly #holder?: LockHolder;
    /** The host's wake-up for the earliest due key. */
    readonly #alarm?: Alarm;
    /** The clock keys come due at, the database's. */
    readonly #clock: Clock;
    /** How long a key may fail transiently before its failures are reported. */
    readonly #transientFor: number;
    /** The earliest due time the alarm is set to, absent for none. */
    #alarmed: number | undefined;
    /** The due time of the first unsettled key, absent once all settled. */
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
    /** The relists that an idle check asks of the running follow. */
    readonly #relists = new Notify();
    /** The changes of the watched tables. */
    readonly #retables = new Notify();
    /** The logged tables the controllers read and watch, which the follow reads, one per name. */
    #watched: readonly Table[] = [];
    /** Whether the loop stopped, after which nothing more runs. */
    #isStopped = false;
    /** The arrivals of work. */
    readonly #arrivals = new Notify();
    /** The jobs a start continues from their set's position. */
    #continued: ReadonlySet<Job> = new Set();
    /** The signal of the running loop, absent before it runs. */
    #signal: AbortSignal | undefined;
    /** The loops, activations and settles a run waits for once stopped. */
    readonly #tasks = new Set<Promise<void>>();
    /** Each set's checkpoint as the loop last read or wrote it, by name. */
    readonly #checkpointed = new Map<string, Checkpoint & { readonly tables: readonly string[] }>();
    /** Each set's latest log sequence for its own watched tables, by position name. */
    readonly #sequences = new Map<string, number>();
    /** The checkpoint each cursor's last pass left, by cursor name, absent before its first. */
    readonly #taken = new Map<string, number | undefined>();
    /** The time each set's position was last written at, by its name, in UTC epoch milliseconds. */
    readonly #written = new Map<string, number>();
    /** The releases of removed jobs' locks in flight, by lock name. */
    readonly #releasing = new Map<string, Promise<void>>();
    /** How often the loop saves a set's position at most, in milliseconds. */
    readonly #positionInterval: number;
    /** The checkpoints to write once stopped, read before the running keys ended. */
    #stopped: ReadonlyMap<ControllerSet, LogCursor & Checkpoint> = new Map();
    /** Why the idle loop last left positions unwritten, logged once per change. */
    #deferred = "";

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
            /** How often it saves a set's position at most, in milliseconds. */
            readonly positionInterval?: number;
        } = {},
    ) {
        // start idle
        this.database = database;
        const instruments = TelemetryScope.of(
            import.meta.destack.package,
            database.state.environment.telemetry,
        );
        this.#instruments = instruments;
        this.#metrics = ControlLoop.#declare(instruments, []);
        this.#monotonic = database.state.environment.telemetry.monotonic;
        this.#retry = { ...RETRY, ...options.retry };
        this.#clock = database.state.environment.clock;
        this.#transientFor = options.transientFor ?? LASTING_FAILURE_MILLISECONDS;
        if (options.alarm !== undefined) {
            this.#alarm = options.alarm;
        }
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

        // take the sets as jobs added to an empty loop
        this.update(sets);
    }

    /** Run other sets: kept jobs take new definitions, removed ones stop, added ones start. */
    update(sets: readonly ControllerSet[]): void {
        // identify each definition, refusing an identity declared twice
        const declared = sets.flatMap((set) =>
            ControlLoop.#definitionsOf(set).map((definition) => ({
                set,
                definition,
                identity: ControlLoop.#identity(set, definition),
            })),
        );
        const identities = new Set<string>();
        for (const { definition, identity } of declared) {
            if (identities.has(identity)) {
                throw new TypeError(`job '${definition.name}' is declared twice at one position`);
            }
            identities.add(identity);
        }

        // take the running job of each identity, else a new one
        const running = new Map(this.#jobs.map((job) => [job.identity, job]));
        const jobs = declared.map(
            ({ definition, identity }) => running.get(identity) ?? new Job(identity, definition),
        );
        const previous = new Set(this.#jobs);
        const added = jobs.filter((job) => !previous.has(job));

        // check and compile the definitions before any change, refusing a bad one
        const compiled = declared.flatMap(({ definition }, index) => {
            if (!ControlLoop.#isCursor(definition)) {
                ControlLoop.check(definition);
            }

            return ControlLoop.#isCursor(definition) || ControlLoop.#isProjection(definition)
                ? []
                : [[nth(jobs, index), ControlLoop.#compile(nth(jobs, index), definition)] as const];
        });
        // release the locks of removed jobs no other job takes over, once taken
        const current = new Set(jobs);
        const removed = this.#jobs.filter((job) => !current.has(job));
        const locks = new Set(jobs.map((job) => ControlLoop.#lockName(job)));
        const released = removed.filter((job) => !locks.has(ControlLoop.#lockName(job)));
        const releasing = this.#release(released);
        this.#track(releasing);

        // let takes of the released names wait for the release, forgetting it once it ends
        for (const job of released) {
            const name = ControlLoop.#lockName(job);
            this.#releasing.set(name, releasing);
            const forget = () => {
                if (this.#releasing.get(name) === releasing) {
                    this.#releasing.delete(name);
                }
            };
            void releasing.then(forget, forget);
        }

        // stop the removed jobs, and drop them from every map
        for (const job of removed) {
            this.#remove(job);
        }

        // drop the positions of removed sets
        const positions = new Set(sets.flatMap((set) => set.position ?? []));
        for (const position of this.#checkpointed.keys()) {
            if (!positions.has(position)) {
                this.#checkpointed.delete(position);
                this.#sequences.delete(position);
                this.#written.delete(position);
            }
        }

        // find the kept controllers with a changed condition and the kept others with a changed version
        const relisted = declared.flatMap(({ definition }, index) => {
            // compare a kept job's condition or version with its new one
            const job = nth(jobs, index);
            const before = job.definition;
            const isConditionChanged =
                "when" in before &&
                "when" in definition &&
                ControlLoop.#conditionText(before.when) !==
                    ControlLoop.#conditionText(definition.when);
            const isVersionChanged =
                !("when" in before) &&
                !("when" in definition) &&
                before.version !== definition.version;

            return previous.has(job) && (isConditionChanged || isVersionChanged) ? [job] : [];
        });

        // run each job by its latest definition, and group the jobs by set
        for (const [index, { definition }] of declared.entries()) {
            const job = nth(jobs, index);
            job.definition = definition;
            job.watchedTables = Job.tablesOf(definition);
        }
        for (const [job, compiledJob] of compiled) {
            job.compiled = compiledJob;
        }
        this.#sets = new Map(
            sets.map((set) => [set, jobs.filter((_, index) => nth(declared, index).set === set)]),
        );
        this.#jobs = jobs;
        this.#metrics = ControlLoop.#declare(this.#instruments, jobs);

        // continue the jobs the log fully decides from their set's position
        this.#continued = new Set(
            jobs.filter(
                (job, index) =>
                    nth(declared, index).set.position !== undefined &&
                    ControlLoop.#isContinuable(job.definition) &&
                    ControlLoop.#tables(job.definition).every(
                        (table) => table[TABLE].retention !== "none",
                    ),
            ),
        );

        // note the unlogged tables each job reads
        for (const job of jobs) {
            job.unlogged = ControlLoop.#tables(job.definition)
                .filter((table) => table[TABLE].retention === "none")
                .map((table) => table[TABLE].sqlName);
        }

        // follow the new watched tables, once per name
        const watched = [
            ...new Map(
                jobs
                    .flatMap((job) => ControlLoop.#tables(job.definition))
                    .map((table) => [table[TABLE].sqlName, table]),
            ).values(),
        ].filter((table) => table[TABLE].retention !== "none");
        const before = new Set(this.#watched.map((table) => table[TABLE].sqlName));
        const isRetabled =
            watched.length !== before.size ||
            watched.some((table) => !before.has(table[TABLE].sqlName));
        this.#watched = watched;
        if (isRetabled) {
            this.#retables.notify();
        }

        // log the update's added, removed and kept jobs
        this.#instruments.log.info("destack.controller.loop.updated", {
            "db.namespace": this.database.state.name,
            "destack.controller.added": added.map((job) => job.name),
            "destack.controller.removed": removed.map((job) => job.name),
            "destack.controller.kept": jobs.length - added.length,
        });

        // list the running jobs with a changed condition or version again
        for (const job of relisted) {
            if (this.#signal !== undefined && this.#isListed && job.status === "active") {
                this.#track(this.#relist(job));
            }
        }

        // activate the added jobs of each set, or leave them to the loop's start
        for (const [set, members] of this.#sets) {
            this.#add(
                set,
                members.filter((job) => !previous.has(job)),
            );
        }
    }

    /** Write a condition as text, its comparisons to the loop's time by their offsets. */
    static #conditionText(condition: Condition): string {
        return JSON.stringify(condition, (_field, value: unknown) =>
            value instanceof Now ? { now: [value.offset, value.scale, value.unit ?? null] } : value,
        );
    }

    /** Read a definition's identity: its set's position, kind, name, own tables and key fields. */
    static #identity(set: ControllerSet, definition: JobDefinition): string {
        // take the tables it owns, and the fields its keys are made of
        const tables = (
            ControlLoop.#isCursor(definition)
                ? definition.tables
                : ControlLoop.#isProjection(definition)
                  ? definition.all.map((each) => each.table)
                  : [definition.table]
        ).map((table) => table[TABLE].sqlName);
        const key = ControlLoop.#isCursor(definition)
            ? []
            : ControlLoop.#isProjection(definition)
              ? [definition.key]
              : (definition.by ?? definition.table[TABLE].key);

        return canonicalize([
            set.position ?? null,
            ControlLoop.#kind(definition),
            definition.name,
            tables,
            key,
        ]);
    }

    /** List a set's controllers, projections and cursors as one list. */
    static #definitionsOf(set: ControllerSet): JobDefinition[] {
        return [...set.controllers, ...set.projections, ...set.cursors];
    }

    /** Refuse stored conditions along a path, and names a table does not log. */
    static check(job: JobTrigger): void {
        // refuse a condition on a name that its table does not log
        const own = "all" in job ? job.all : [{ table: job.table, where: job.when }];
        for (const { table, where = {} } of own) {
            ControlLoop.#requireLogged(job, table, ControlLoop.#names(table, where));
        }

        // check each table it watches
        for (const read of job.reads ?? []) {
            // refuse a blocking watch that no subquery of a controller's rows can test
            const isTested =
                "table" in job &&
                read.table !== job.table &&
                read.on !== undefined &&
                read.path === undefined &&
                read.matches === undefined;
            if (read.isBlocking === true && !isTested) {
                throw new TypeError(
                    `job '${job.name}' cannot leave out rows by '${read.table[TABLE].sqlName}': must be a controller watching another table by 'on' alone`,
                );
            }

            // refuse stored conditions along a path, which match the changed row alone
            if (read.matches !== undefined && read.path !== undefined) {
                throw new TypeError(`job '${job.name}' matches stored conditions along a path`);
            }

            // refuse a field or a condition that the watched table does not log
            const compared = ControlLoop.#names(read.table, read.where ?? {});
            ControlLoop.#requireLogged(job, read.table, [...read.fields, ...compared]);

            // refuse keys that the reached rows or the job's rows lack
            if (read.isListing !== true) {
                const { table, columns } = ControlLoop.#keysOf(job, read);
                const reached = read.path?.at(-1)?.table ?? read.table;
                const on = read.on ?? Object.fromEntries(columns.map((column) => [column, column]));
                const matched = ControlLoop.#names(table, read.matches?.where ?? {});
                ControlLoop.#requireLogged(job, reached, Object.values(on));
                ControlLoop.#requireLogged(job, table, [...Object.keys(on), ...matched]);
            }
        }
    }

    /** List the names a condition on a table compares: its fields and its relations. */
    static #names(table: Table, where: Condition): string[] {
        const predicate = Condition.resolve(where, Namespace.fields(table));

        return [
            ...Predicate.fields(predicate),
            ...Predicate.relations(predicate).map(({ via }) => via),
        ];
    }

    /** Refuse names that a job reads and a table does not log. */
    static #requireLogged(job: JobTrigger, table: Table, names: readonly string[]): void {
        const { logged, sqlName } = table[TABLE];
        const unknown = names.filter(
            (name) => !Object.hasOwn(logged, JsonKey.split(name)?.column ?? name),
        );
        if (unknown.length > 0) {
            throw new TypeError(
                `job '${job.name}' reads fields '${unknown.join("', '")}' that table '${sqlName}' does not log`,
            );
        }
    }

    /** Read the table with the keys a watch wakes, and its columns holding them. */
    static #keysOf(
        job: JobTrigger,
        watch: Watch,
    ): { readonly table: Table; readonly columns: readonly string[]; readonly where?: Condition } {
        // key the watch by the projection's input on its table, else its first
        if ("all" in job) {
            const { column, ...input } =
                job.all.find((each) => each.table === watch.table) ?? nth(job.all, 0);

            return { ...input, columns: [column] };
        }

        // key it by the controller's rows
        return { table: job.table, columns: job.by ?? job.table[TABLE].key };
    }

    /** Declare the loop's metrics, their attributes taking its jobs' names and tables. */
    static #declare(instruments: TelemetryScope, jobs: readonly Job[]) {
        // take the jobs' names and the tables whose changes wake them
        const names = jobs.map((job) => job.name);
        const passed = {
            "destack.controller.name": names,
            "destack.controller.kind": ["reconcile", "follow", "project", "take"],
        };
        const tables = jobs.flatMap(({ definition }) =>
            ControlLoop.#isCursor(definition)
                ? []
                : [
                      ...("table" in definition ? [definition.table] : []),
                      ...(definition.reads ?? []).map((watch) => watch.table),
                  ],
        );

        // declare the pass waits and catch-ups by job and kind
        const { metric } = instruments;
        const waits = metric.histogram("destack.controller.wait_time", {
            unit: "s",
            attributes: passed,
        });
        const catchUps = metric.histogram("destack.controller.catch_up.duration", {
            unit: "s",
            attributes: passed,
        });

        // declare the key wakes by job and table, and the listings by job and what listed them
        const wakes = metric.counter("destack.controller.wakes", {
            unit: "{wake}",
            attributes: {
                "destack.controller.name": names,
                "db.collection.name": [...new Set(tables.map((table) => table[TABLE].sqlName))],
            },
        });
        const listings = metric.counter("destack.controller.listings", {
            unit: "{listing}",
            attributes: {
                "destack.controller.name": names,
                "destack.wake.kind": ["start", "activation", "update", "watch", "time"],
            },
        });

        return { waits, catchUps, wakes, listings };
    }

    /** Stop a removed job and its running keys. */
    #remove(job: Job): void {
        // mark it removed, and stop its running keys
        job.status = "removed";
        const stopped = DatabaseError.of(
            "CONTROL_UNAVAILABLE",
            `job '${job.name}' is unavailable: an update removed it`,
        );
        for (const stop of job.running.values()) {
            stop.abort(stopped);
        }

        // write what a removed cursor deferred
        const { definition } = job;
        if (ControlLoop.#isCursor(definition) && definition.settle !== undefined) {
            this.#track(definition.settle());
        }
    }

    /** Release the locks of removed jobs the loop took, telling the other holders. */
    async #release(jobs: readonly Job[]): Promise<void> {
        // wait until their takes settle
        const holder = this.#holder;
        await Promise.all(jobs.map(async (job) => await job.isLeading()));
        if (holder === undefined || jobs.length === 0) {
            return;
        }

        // release them for other holders, as a failed take may have committed
        const names = await holder.release(jobs.map((job) => ControlLoop.#lockName(job)));
        if (names.length > 0) {
            this.#tracker?.broadcast(RELEASED_TOPIC, names);
        }
    }

    /** List a running job again, keeping the loop busy until listed. */
    async #relist(job: Job): Promise<void> {
        const unsettled = Symbol("update");
        this.#unsettled.add(unsettled);
        try {
            await this.#list(job, "update");
        } finally {
            this.#unsettled.delete(unsettled);
            this.#wake();
        }
    }

    /** Add a set's new jobs: the running loop activates them, else its start does. */
    #add(set: ControllerSet, jobs: readonly Job[]): void {
        // leave a set without new jobs
        if (jobs.length === 0) {
            return;
        }

        // leave them to the start, inactive until a set's activation
        const signal = this.#signal;
        if (signal === undefined) {
            if (set.activation !== undefined) {
                for (const job of jobs) {
                    job.status = "inactive";
                }
            }

            return;
        }

        // continue them from their set's saved position once activated, else list them
        for (const job of jobs) {
            job.status = "inactive";
        }
        this.#track(this.#readPosition(set).then(() => this.#activate(set, jobs, signal)));
    }

    /** Read the saved position of a set an update added, its name fixing the set's jobs. */
    async #readPosition(set: ControllerSet): Promise<void> {
        // leave a set without a position, or one the loop read or wrote
        const { position } = set;
        if (position === undefined || this.#checkpointed.has(position)) {
            return;
        }

        // take the saved position
        const saved = (await this.database.log.checkpointed([position])).get(position);
        if (saved !== undefined) {
            this.#checkpointed.set(position, saved);
        }
    }

    /** Wait for some work before the run ends, failing the loop as the work fails. */
    #track(work: Promise<void>): void {
        const tracked = work.catch((error: unknown) => {
            // stop every loop on a failure
            if (error !== this.#signal?.reason) {
                this.#failing.abort(error);
            }
        });
        this.#tasks.add(tracked);
        tracked.then(() => this.#tasks.delete(tracked)).catch(reportError);
    }

    /** Run the controllers until the signal aborts. */
    run(signal: AbortSignal): Promise<void> {
        // run outside the span of the starter
        const { telemetry } = this.database.state.environment;

        return Telemetry.detach(telemetry, () => this.#run(signal));
    }

    /** Run the loops and activations, releasing the locks at the end. */
    async #run(signal: AbortSignal): Promise<void> {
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
                this.#instruments.log.info("destack.controller.loop.aborted", {
                    ...store,
                    "destack.controller.keys": this.#runningKeys(),
                });
                this.#stopped = this.#isListed ? this.#unsaved(0) : new Map();
            },
            { once: true },
        );

        // run the waiting keys again once another holder releases its locks or stops, or the tracker syncs
        const tracker = this.#tracker;
        const unwatch = [
            tracker?.watchStopped(() => this.#requeueWaiting("every")),
            tracker?.listen(RELEASED_TOPIC, ({ event }) =>
                this.#requeueWaiting(new Set(RELEASED_LOCKS.parse(event))),
            ),
        ];
        if (tracker !== undefined) {
            this.#track(
                abortable(tracker.waitSynced(), running).then(() => {
                    if (!this.#isStopped) {
                        this.#requeueWaiting("every");
                    }
                }),
            );
        }
        try {
            // start the loops and the activations
            this.#signal = running;
            for (const [set, jobs] of this.#sets) {
                if (set.activation !== undefined) {
                    this.#track(this.#activate(set, jobs, running));
                }
            }
            for (const loop of [
                this.#listen(running),
                this.#follow(running),
                this.#listUnlogged(running),
                this.#work(running),
            ]) {
                this.#track(loop);
            }

            // wait for every loop and activation to end, its running reconciliations included
            while (this.#tasks.size > 0) {
                await Promise.all(this.#tasks);
            }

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
                await this.#save(this.#stopped);
            }

            // leave a closing database's locks for the next instance to take over
            if (tracker !== undefined && !this.database.state.isClosing) {
                await Promise.all(this.#jobs.map(async (job) => await job.isLeading()));
                const names = await present(this.#holder, "the loop's lock holder").release();
                if (names.length > 0) {
                    tracker.broadcast(RELEASED_TOPIC, names);
                }
            }
        }
        signal.throwIfAborted();
    }

    /** The keys waiting or settling: due now and not running, or running and not yet settled. */
    get depth(): number {
        // count each due key once, leaving the running keys their settling counts
        const at = this.#clock.now();
        let due = 0;
        for (const job of this.#jobs) {
            for (const [key, entry] of job.due) {
                due += entry.at <= at && !job.running.has(key) ? 1 : 0;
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
    static #compile(job: Job, controller: Controller): Compiled {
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

        // resolve the condition once for matching, field listing and SQL rendering
        const resolved = Condition.resolve(controller.when, Namespace.fields(controller.table));

        return {
            job,
            controller,
            resolved,
            when: Predicate.compile(resolved, controller.table),
            terms,
            branches: branches.length === 0 ? [top] : branches,
            times: new Map(terms.map((term) => [term.now.placeholder, term.now])),
            key: controller.by ?? controller.table[TABLE].key,
            fields: Predicate.fields(resolved),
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

    /** Build a table controller's name: the package's account, the table and the verb. */
    static controllerName(table: Table, verb: string): string {
        const { handle } = PackageName.split(table[TABLE].package.name);

        return `${handle}.${table[TABLE].name.replaceAll("-", "_")}.${verb}`;
    }

    /** Declare the controller deleting a table's expired rows, a page at a time. */
    static expiry(table: Table, database: DatabaseConnection): Controller {
        // delete the rows whose expiry passed, refusing a table without one
        const { expiry, key } = table[TABLE];
        if (expiry === undefined) {
            throw new TypeError(`table '${table[TABLE].name}' has no expiry column`);
        }

        return {
            name: ControlLoop.controllerName(table, "expire"),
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
    static #isCursor(controller: JobDefinition): controller is Cursor {
        return "take" in controller;
    }

    /** Report whether a job is a projection over inputs. */
    static #isProjection(job: JobDefinition): job is Projection {
        return "project" in job;
    }

    /** Report whether the log and the saved wakes alone decide a job's keys. */
    static #isContinuable(job: JobDefinition): boolean {
        return ControlLoop.#isProjection(job)
            ? job.result === "rows"
            : !ControlLoop.#isCursor(job) && "reconcile" in job;
    }

    /** List a set's continued jobs. */
    #continuedOf(set: ControllerSet): Job[] {
        return found(this.#sets, set).filter((each) => this.#continued.has(each));
    }

    /** List the tables a job reads: its own and watched tables, or a cursor's. */
    static #tables(job: JobDefinition): readonly Table[] {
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
        await abortable(this.database.log.listening(), signal);
        this.#isListening = true;
        this.#wake();
    }

    /** List the matching rows, then follow the logged tables from the loop's position. */
    async #follow(signal: AbortSignal): Promise<void> {
        // read each set's saved position
        const names = [...this.#sets.keys()].flatMap((set) => set.position ?? []);
        const saved = await this.database.log.checkpointed(names);
        for (const [name, position] of saved) {
            this.#checkpointed.set(name, position);
        }

        // continue the running sets' jobs at the first listing, else list every job
        const active = () => this.#jobs.filter((job) => job.status === "active");
        let isFirst = true;
        let isListing = true;
        let after = 0;
        while (!signal.aborted) {
            // list the jobs at the start and after a compaction, reading the position before
            if (isListing) {
                after = (await this.database.log.position()).sequence;
                const continued = new Set<Job>();
                const running = isFirst
                    ? [...this.#sets].filter(([set]) => set.activation === undefined)
                    : [];
                const resumedSets = new Set<ControllerSet>();
                for (const [set, members] of running) {
                    const jobs = members.filter((job) => job.status === "active");
                    if (await this.#resume(set, jobs, after, signal)) {
                        resumedSets.add(set);
                        for (const job of jobs.filter((each) => this.#continued.has(each))) {
                            continued.add(job);
                        }
                    }
                }
                isFirst = false;
                const pending = active().filter((controller) => !continued.has(controller));
                await this.#probeEmpty(pending);
                await Promise.all(pending.map((controller) => this.#list(controller, "start")));
                for (const [set, members] of this.#sets) {
                    if (
                        set.position !== undefined &&
                        !resumedSets.has(set) &&
                        members.some((job) => job.status === "active" && this.#continued.has(job))
                    ) {
                        this.#sequences.set(set.position, after);
                    }
                }
                this.#followed = after;
                this.#selected = after;
                this.#isListed = true;
                this.#started.resolve();
                this.#wake();
            }

            // wait for watched tables
            const retables = this.#retables.signal;
            const tables = this.#watched;
            if (tables.length === 0) {
                await waitAborted(signal, retables);
                isListing = false;
                continue;
            }

            // follow the changes after the listing
            const relists = this.#relists.signal;
            const following = AbortSignal.any([signal, relists, retables]);
            let isCompacted = false;
            try {
                for await (const page of this.database.log.follow({ tables, after }, following)) {
                    // select the keys of the page's changes in one span
                    const touched = new Set(
                        page.changes.map((change) => change.table[TABLE].sqlName),
                    );
                    await this.#instruments.span(
                        "destack.controller.select",
                        {
                            "destack.controller.tables": [...touched],
                            "destack.controller.changes": page.changes.length,
                        },
                        async () => {
                            for (const change of page.changes) {
                                await this.#changed(change);
                            }
                        },
                        { duration: false },
                    );

                    // advance only the sets whose watched tables changed on this page
                    if (touched.size > 0) {
                        this.#advanceSets(touched, page.sequence);
                    }

                    // record the consumed sequence for idle waiters, and let other tasks run
                    this.#followed = Math.max(this.#followed, page.sequence);
                    this.#wake();
                    await this.database.state.environment.scheduler.yield();
                }
            } catch (error) {
                // restart after a compaction, relist or retable
                isCompacted = DatabaseError.is(error, "CHANGES_NOT_FOUND");
                const isRestarted = error === relists.reason || error === retables.reason;
                if (!isCompacted && !isRestarted) {
                    throw error;
                }
            }

            // list again when asked, else follow the new tables from the last selected change
            isListing = isCompacted || relists.aborted;
            after = this.#selected;
        }
    }

    /** Continue some of a set's jobs from its saved position, false to list them. */
    async #resume(
        set: ControllerSet,
        jobs: readonly Job[],
        until: number,
        signal: AbortSignal,
    ): Promise<boolean> {
        // read where the set's jobs stopped, listing again if a release added a table
        const continued = jobs.filter((job) => this.#continued.has(job));
        const { position } = set;
        const from = position === undefined ? undefined : this.#checkpointed.get(position);
        if (continued.length === 0 || position === undefined || from === undefined) {
            return false;
        }
        const savedTables = new Set(from.tables);
        const currentTables = [
            ...new Set(continued.flatMap((job) => ControlLoop.#tables(job.definition))),
        ];
        if (currentTables.some((table) => !savedTables.has(table[TABLE].sqlName))) {
            return false;
        }

        // wake them at their saved wakes, for their due keys, then for the changes since
        for (const job of continued) {
            const { wake, due = {} } = from.jobs[job.name] ?? {};
            if (wake !== undefined) {
                this.#wakeAt(job, wake);
            }
            for (const [key, at] of Object.entries(due)) {
                this.#enqueue(job, key, Math.max(at, this.#clock.now()), "retry");
            }
        }

        // replay changes since the saved checkpoint, recording the set's latest sequence
        const replayed = await this.#replay(continued, from.sequence, until, signal);
        if (replayed === undefined) {
            return false;
        }
        this.#sequences.set(position, replayed);

        return true;
    }

    /** Run some of a set's jobs once the set is activated. */
    async #activate(set: ControllerSet, jobs: readonly Job[], signal: AbortSignal): Promise<void> {
        // wait for activation, then for the first listing
        await set.activation?.(signal);
        await abortable(this.#started.promise, signal);

        // mark the loop and the jobs still in it busy, activating them
        const unsettled = Symbol("activation");
        this.#unsettled.add(unsettled);
        const active = jobs.filter((job) => job.status === "inactive");
        for (const job of active) {
            job.status = "active";
            job.unsettled += 1;
        }
        try {
            // note the last change selected without them
            const until = this.#selected;

            // continue from the position, else list
            const isResumed = await this.#resume(set, active, until, signal);

            // log whether the set continued from its position or listed its jobs
            const checkpoint =
                set.position === undefined
                    ? undefined
                    : this.#checkpointed.get(set.position)?.sequence;
            this.#instruments.log.info("destack.controller.set.activated", {
                "db.namespace": this.database.state.name,
                ...(set.position === undefined
                    ? {}
                    : { "destack.controller.position": set.position }),
                ...(checkpoint === undefined
                    ? {}
                    : { "destack.controller.checkpoint": checkpoint }),
                "destack.controller.jobs": active.map((job) => job.name),
                "destack.controller.resumed": isResumed,
            });

            // list the jobs it did not continue
            const pending = active.filter((job) => !isResumed || !this.#continued.has(job));
            await this.#probeEmpty(pending);
            await Promise.all(pending.map((job) => this.#list(job, "activation")));
            if (set.position !== undefined && !isResumed) {
                this.#sequences.set(set.position, until);
            }
        } finally {
            // settle the loop and the activated jobs
            for (const job of active) {
                job.unsettled -= 1;
            }
            this.#unsettled.delete(unsettled);
            this.#wake();
        }
    }

    /** Wake jobs for changes in a log range, returning the last matched sequence or undefined. */
    async #replay(
        jobs: readonly Job[],
        from: number,
        until: number,
        signal: AbortSignal,
    ): Promise<number | undefined> {
        // read the changes up to the last one selected without them
        if (until <= from) {
            return from;
        }
        const tables = [...new Set(jobs.flatMap((each) => ControlLoop.#tables(each.definition)))];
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
            let latest = from;
            for await (const page of pages) {
                const matched = page.changes.filter((each) => each.sequence <= until);
                for (const change of matched) {
                    for (const job of jobs) {
                        await this.#wakeJob(job, change, this.#clock.now());
                    }
                }
                if (matched.length > 0) {
                    latest = Math.max(latest, Math.min(page.sequence, until));
                }
                if (page.sequence >= until) {
                    break;
                }
            }

            return latest;
        } catch (error) {
            // report compaction
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        } finally {
            reading.abort();
        }
    }

    /** Advance each set's sequence when any of its continued jobs watches a touched table. */
    #advanceSets(touched: ReadonlySet<string>, sequence: number): void {
        for (const set of this.#sets.keys()) {
            const { position } = set;
            if (position === undefined) {
                continue;
            }
            const isTouched = this.#continuedOf(set).some((job) =>
                ControlLoop.#tables(job.definition).some((table) =>
                    touched.has(table[TABLE].sqlName),
                ),
            );
            if (isTouched) {
                const previous = this.#sequences.get(position) ?? 0;
                this.#sequences.set(position, Math.max(previous, sequence));
            }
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

        // take a read table's change for matching cursors synchronously before awaiting any job
        for (const job of this.#jobs) {
            if (
                job.status !== "active" ||
                !job.watchedTables.has(name) ||
                !ControlLoop.#isCursor(job.definition)
            ) {
                continue;
            }
            const cursor = job.definition;
            const isRead = (tables: readonly Table[]) =>
                tables.some((table) => table[TABLE].sqlName === name);
            if (!isObservation || isRead(cursor.observed ?? [])) {
                const untaken = (job.due.get(ONE_CHECKPOINT)?.changes ?? 0) + 1;
                const isFull = untaken >= (cursor.batch?.size ?? Infinity);
                const wait = isFull ? 0 : (cursor.batch?.age ?? 0);
                this.#enqueue(job, ONE_CHECKPOINT, at + wait, change);
            }
        }

        // wake matching active controllers and projections
        for (const job of this.#jobs) {
            if (
                job.status !== "active" ||
                !job.watchedTables.has(name) ||
                ControlLoop.#isCursor(job.definition)
            ) {
                continue;
            }
            await this.#wakeJob(job, change, at);
        }
    }

    /** Select the keys a committed change wakes in a job. */
    async #wakeJob(job: Job, change: Change, at: number): Promise<void> {
        // leave a job an update removed while the change was selected, and a cursor
        const { definition } = job;
        if (job.status === "removed" || ControlLoop.#isCursor(definition)) {
            return;
        }

        // take the keys a projection's watched inputs' change touches
        const isObservation = Change.isObservation(change);
        if (ControlLoop.#isProjection(definition)) {
            await this.#wakeWatched(job, definition, change, isObservation, (fields) =>
                ProjectionKey.parse(fields[definition.key]),
            );
        }
        // wake its own rows, then its watched tables
        else {
            this.#wakeOwn(present(job.compiled, job.name), change, isObservation, at);
            await this.#wakeWatched(job, definition, change, isObservation, (fields) =>
                canonicalize(fields),
            );
        }
    }

    /** Select the row a committed change of a controller's own table leaves. */
    #wakeOwn(compiled: Compiled, change: Change, isObservation: boolean, at: number): void {
        // skip other tables
        const { job, controller } = compiled;
        if (controller.table[TABLE].sqlName !== change.table[TABLE].sqlName) {
            return;
        }

        // tell the running key of the row before its change, then select the row after it
        //  unless an observation leaves every field the condition reads as it was
        const before = Change.before(change);
        const after = Change.after(change);
        if (before !== null) {
            this.#notify(job, ControlLoop.#keyOf(compiled, before));
        }
        const isRead = [...compiled.fields].some(
            (field) => !JsonValue.equals(before?.[field] ?? null, after?.[field] ?? null),
        );
        if (after !== null && (!isObservation || isRead)) {
            this.#select(compiled, after, at, change);
        }
    }

    /** Enqueue the keys a change of a job's watched tables reaches along their references. */
    async #wakeWatched(
        job: Job,
        definition: Controller | Projection,
        change: Change,
        isObservation: boolean,
        keyOf: (fields: KeyFields) => string,
    ): Promise<void> {
        // take the watches of the changed table
        const name = change.table[TABLE].sqlName;
        const watches = (definition.reads ?? []).filter(
            (watch) =>
                watch.table[TABLE].sqlName === name &&
                (!isObservation || watch.isObserving === true),
        );
        const fields = ControlLoop.#isProjection(definition)
            ? [definition.key]
            : (definition.by ?? definition.table[TABLE].key);
        for (const watch of watches) {
            // list the job again once a listing watch's change reaches a row
            if (watch.isListing === true) {
                if ((await this.#walk(watch, ControlLoop.#images(watch, change))).length > 0) {
                    this.#metrics.wakes.add(1, {
                        "destack.controller.name": job.name,
                        "db.collection.name": name,
                    });
                    await this.#list(job, "watch");
                }
            }
            // take the keys reached, or those of the rows with work that nothing blocks now
            else {
                const reached =
                    watch.isBlocking === true
                        ? await this.#freed(present(job.compiled, job.name), watch, change)
                        : await this.#reached(watch, change, {
                              fields,
                              ...ControlLoop.#keysOf(definition, watch),
                          });
                for (const keyFields of reached) {
                    const key = keyOf(keyFields);
                    this.#notify(job, key);
                    this.#enqueue(job, key, this.#clock.now(), change);
                }
            }
        }
    }

    /** Read the key fields of the rows that a blocking change reaches and no watch blocks now. */
    async #freed(compiled: Compiled, watch: Watch, change: Change): Promise<readonly KeyFields[]> {
        // leave a change of a row that blocked nothing, or still blocks the same rows
        const before = Change.before(change);
        const after = Change.after(change);
        const images = ControlLoop.#images(watch, change);
        const reached = Object.entries(watch.on ?? {});
        const isBlocking =
            after !== null &&
            images.includes(after) &&
            reached.every(([, column]) => before?.[column] === after[column]);
        if (before === null || !images.includes(before) || isBlocking) {
            return [];
        }

        // read the rows with work that it blocked
        const { controller, key } = compiled;
        const placeholders = this.#bound(compiled, this.#clock.now());
        const fields = reached.map(([name, column]) => [name, before[column]]);
        const where = ControlLoop.matching(
            controller,
            KEY_FIELDS.parse(Object.fromEntries(fields)),
            placeholders,
        );
        const freed = await this.database.select().from(controller.table).where(where);

        // read their keys
        return freed.map((row) =>
            KEY_FIELDS.parse(Object.fromEntries(key.map((field) => [field, row[field]]))),
        );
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
        // take the images the watch reads, skipping tables confirmed empty at their current version
        const { fields: keyFields, table } = job;
        const tableName = table[TABLE].sqlName;
        const tableVersion = this.database.cacheVersions([tableName])?.[0];
        if (tableVersion !== undefined && this.#emptyTables.get(tableName) === tableVersion) {
            return [];
        }
        const images = ControlLoop.#images(watch, change);
        let rows = images;

        // walk the path to its rows
        rows = await this.#walk(watch, rows);

        // take the job's rows whose stored condition a changed image matches
        const { matches } = watch;
        if (matches !== undefined) {
            const stored = await this.#where(table, matches.where);
            rows = stored.filter((row) =>
                matches.conditions(row).some((condition) => {
                    const match = this.#stored(watch.table, condition);

                    return images.some((image) => ControlLoop.#isMatch(match, image));
                }),
            );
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
        if (
            !isKeyed &&
            matched.length > 0 &&
            keyed.length === 0 &&
            tableVersion !== undefined &&
            (await this.database.select().from(table).limit(1)).length === 0
        ) {
            this.#emptyTables.set(tableName, tableVersion);
        }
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

        // compile it on the table's records as a query reads it, starting over once the cache is full
        const condition = table[TABLE].condition(Condition.schema.parse(value));
        const match = ControlLoop.#match(table, condition);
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
            fields.every((field) =>
                JsonValue.equals(
                    JsonKey.read(before, field) ?? null,
                    JsonKey.read(after, field) ?? null,
                ),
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
        const { job } = compiled;
        const key = ControlLoop.#keyOf(compiled, row);
        this.#notify(job, key);

        // take a matching row's key, or wake at a waiting row's due time
        if (this.#matches(compiled, compiled.when, row, at)) {
            this.#enqueue(job, key, at, change);
        } else if (
            compiled.terms.length > 0 &&
            this.#matches(compiled, compiled.when, row, undefined)
        ) {
            const due = ControlLoop.#dueOf(compiled, row);
            if (due !== undefined) {
                this.#wakeAt(job, due);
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
        // leave a job an update removed while its listing ran
        if (controller.status === "removed") {
            return;
        }

        // take the earlier wake
        const current = controller.wake;
        if (current === undefined || at < current) {
            controller.wake = at;
            this.#wake();
        }
    }

    /** Tell why a job lists instead of continuing from its set's position. */
    #uncontinued(job: Job): string {
        // read the job's set and its saved position
        const definition = job.definition;
        const set = [...this.#sets].find(([, members]) => members.includes(job))?.[0];
        const position = set?.position;

        // tell what the job's shape lacks, else what its set lacks
        if (ControlLoop.#isCursor(definition)) {
            return "cursor";
        } else if (ControlLoop.#isProjection(definition) && definition.result !== "rows") {
            return "projection";
        } else if (!ControlLoop.#isContinuable(definition)) {
            return "follow";
        } else if (job.unlogged.length > 0) {
            return `unlogged ${job.unlogged.join(" ")}`;
        } else if (position === undefined) {
            return "unpositioned";
        } else if (!this.#checkpointed.has(position)) {
            return "uncheckpointed";
        } else {
            return "compacted";
        }
    }

    /** Probe empty tables of a job batch in one query, recording their commit versions. */
    async #probeEmpty(jobs: readonly Job[]): Promise<void> {
        // collect distinct tables across controllers and projections when the watch versions commits
        const { commits } = this.database.state;
        if (!commits.isComplete) {
            return;
        }
        const tables = new Map<string, Table>();
        for (const job of jobs) {
            const { definition } = job;
            if (ControlLoop.#isCursor(definition)) {
                continue;
            } else if (ControlLoop.#isProjection(definition)) {
                for (const input of definition.all) {
                    tables.set(input.table[TABLE].sqlName, input.table);
                }
            } else {
                const table = present(job.compiled, job.name).controller.table;
                tables.set(table[TABLE].sqlName, table);
            }
        }
        if (tables.size < 2) {
            return;
        }

        // check every table's emptiness in one statement, recording tables whose version held
        const entries = [...tables.entries()];
        const names = entries.map(([name]) => name);
        if (!names.every((name) => commits.isVersioned(name))) {
            return;
        }
        const before = this.database.cacheVersions(names);
        if (before === undefined) {
            return;
        }
        const probes = entries.map(
            ([, table], index) =>
                sql`(EXISTS (SELECT 1 FROM ${table})) AS ${sql.identifier(`t${index}`)}`,
        );
        const [row] = await this.database.all(sql`SELECT ${sql.join(probes, sql`, `)}`);
        const after = this.database.cacheVersions(names);
        if (row === undefined || after === undefined) {
            return;
        }
        for (let index = 0; index < names.length; index += 1) {
            const name = nth(names, index);
            const value = row[`t${index}`];
            const version = before[index];
            const isEmpty = value === 0 || value === false || value === "0";
            if (isEmpty && version !== undefined && version === after[index]) {
                this.#emptyTables.set(name, version);
            }
        }
    }

    /** List a controller's matching keys and its next wake, one listing at a time. */
    #list(controller: Job, by: Listing): Promise<void> {
        // count the listing by what listed it
        const listed = { "destack.controller.name": controller.name, "destack.wake.kind": by };
        this.#metrics.listings.add(1, listed);

        // read the job's keys in a span after its listing in flight, unsettled until read
        const attributes = {
            ...listed,
            ...(by === "start" || by === "activation"
                ? { "destack.controller.uncontinued": this.#uncontinued(controller) }
                : {}),
        };
        controller.unsettled += 1;
        const listing = controller.listing
            .then(() =>
                this.#instruments.span(
                    "destack.controller.list",
                    attributes,
                    () => this.#read(controller, by),
                    { duration: false },
                ),
            )
            .finally(() => {
                controller.unsettled -= 1;
            });
        controller.listing = listing.catch(() => {});

        return listing;
    }

    /** List a keyless controller's one key while any of its rows matches. */
    async #firstMatch(table: Table, where: SQL | undefined): Promise<readonly Row[]> {
        const [matching] = await this.database.select().from(table).where(where).limit(1);

        return matching === undefined ? [] : [{}];
    }

    /** Read a controller's matching keys, enqueueing those not failing, and its next due row. */
    async #read(job: Job, by: Listing): Promise<void> {
        // leave a job an update removed before its listing ran
        if (job.status === "removed") {
            return;
        }

        // take a listed cursor once its batch passes
        const { definition } = job;
        if (ControlLoop.#isCursor(definition)) {
            const { batch, interval, tables } = definition;
            job.wake = interval === undefined ? undefined : this.#clock.now() + interval;
            const due = await this.#readDue(definition);

            // leave an empty batch, whose write wakes a host
            const isEmpty = due === null && batch !== undefined && tables.length > 0;
            if (isEmpty && interval === undefined) {
                return;
            }
            const next = due ?? this.#clock.now() + (isEmpty ? 0 : (batch?.age ?? 0));
            this.#enqueue(job, ONE_CHECKPOINT, next, by);

            return;
        }

        // take every key of a projection: the distinct values of its key-defining inputs' columns
        if (ControlLoop.#isProjection(definition)) {
            const keys = new Set<string>();
            for (const { table, column, where } of definition.all) {
                const tableName = table[TABLE].sqlName;
                const version = this.#emptyTables.get(tableName);
                if (
                    version !== undefined &&
                    this.database.cacheVersions([tableName])?.[0] === version
                ) {
                    continue;
                }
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
            for (const key of keys) {
                if (!job.failures.has(key)) {
                    this.#enqueue(job, key, this.#clock.now(), by);
                }
            }

            return;
        }

        // read the matching keys at the loop's time, skipping tables probed empty at the same version
        const compiled = present(job.compiled, job.name);
        const { controller } = compiled;
        const { table } = controller;
        const at = this.#clock.now();
        job.wake = undefined;
        const tableName = table[TABLE].sqlName;
        const version = this.#emptyTables.get(tableName);
        if (version !== undefined && this.database.cacheVersions([tableName])?.[0] === version) {
            return;
        }

        // check a keyless single-time controller with one earliest-row aggregate
        const [only] = compiled.terms;
        const isKeylessSingleTime =
            compiled.key.length === 0 &&
            compiled.terms.length === 1 &&
            only !== undefined &&
            controller.when["OR"] === undefined;
        if (isKeylessSingleTime) {
            const column = table[TABLE].column(only.field);
            const rest = Predicate.render(
                compiled.resolved,
                Predicate.bind(table, this.#bound(compiled, undefined)),
            );
            const [oldest] = await this.database
                .select({ value: min(column) })
                .from(table)
                .where(rest);
            const due = only.now.due(oldest?.value, only.isInclusive);
            // stop once no row matches, or wake at the earliest future row
            if (due === undefined) {
                return;
            } else if (due > at) {
                this.#wakeAt(job, due);

                return;
            }
            const key = ControlLoop.#keyOf(compiled, {});
            if (!job.failures.has(key)) {
                this.#enqueue(job, key, at, by);
            }
        }
        // select every matching key, or only the ones due since the last listing when woken by time
        else {
            const matchingAt = (time: number) =>
                Predicate.render(
                    compiled.resolved,
                    Predicate.bind(table, this.#bound(compiled, time)),
                );
            const isPartial = by === "time" && compiled.key.length > 0 && job.unlogged.length === 0;
            const since = isPartial ? job.listedAt : undefined;
            const columns = Object.fromEntries(
                compiled.key.map((field) => [field, table[TABLE].column(field)]),
            );
            const where =
                since === undefined
                    ? matchingAt(at)
                    : and(matchingAt(at), sql`(${matchingAt(since)}) IS NOT TRUE`);
            const rows =
                compiled.key.length === 0
                    ? await this.#firstMatch(table, where)
                    : await this.database.selectDistinct(columns).from(table).where(where);
            for (const row of rows) {
                const key = ControlLoop.#keyOf(compiled, row);
                if (!job.failures.has(key)) {
                    this.#enqueue(job, key, at, by);
                }
            }
            job.listedAt = at;
        }

        // wake at the earliest row not yet due, one aggregate per time comparison
        for (const term of compiled.terms) {
            const column = table[TABLE].column(term.field);
            const bound = term.now.at({ now: at, timeZone: "UTC" });
            const rest = Predicate.render(
                compiled.resolved,
                Predicate.bind(table, this.#bound(compiled, undefined)),
            );
            const [oldest] = await this.database
                .select({ value: min(column) })
                .from(table)
                .where(and(rest, term.isInclusive ? gt(column, bound) : gte(column, bound)));
            const due = term.now.due(oldest?.value, term.isInclusive);
            if (due !== undefined) {
                this.#wakeAt(job, due);
            }
        }
    }

    /** Read when a cursor's batch passes: at once unplaced or filled, null without changes. */
    async #readDue(cursor: Cursor): Promise<number | null> {
        // leave a cursor reading no table, which only a start takes
        if (cursor.tables.length === 0) {
            return null;
        }

        // seek each table's first change past the checkpoint, and read whether it is placed
        const checkpoint = sql.relation(LOG_CHECKPOINT);
        const tables = sql.join(
            cursor.tables.map((table) => sql`(${table[TABLE].sqlName})`),
            sql.raw(", "),
        );
        const [row] = await this.database.all(sql`
            WITH tables ("table") AS (VALUES ${tables})
            SELECT
                (SELECT min((
                    SELECT entry.changed_at FROM ${sql.relation(LOG)} AS entry
                    WHERE entry.kind = 'change'
                        AND entry."table" = tables."table"
                        AND entry.sequence > ${placeOf(cursor)}
                    ORDER BY entry.sequence
                    LIMIT 1
                )) FROM tables) AS first,
                (SELECT count(*) FROM ${checkpoint} AS place WHERE place.name = ${cursor.name}) AS placed
        `);

        // take an unplaced or filled cursor at once
        const isPlaced = LogColumn.integer(row?.["placed"]) > 0;
        const first = LogColumn.nullableInteger(row?.["first"]);
        if (!isPlaced || (first !== null && (await this.#isFull(cursor)))) {
            return this.#clock.now();
        } else {
            return first === null ? null : first + (cursor.batch?.age ?? 0);
        }
    }

    /** Report whether a cursor's untaken changes fill its batch's size. */
    async #isFull(cursor: Cursor): Promise<boolean> {
        // leave a cursor without a size or tables
        const size = cursor.batch?.size;
        if (size === undefined || cursor.tables.length === 0) {
            return false;
        }

        // count the changes past the checkpoint up to the size
        const tables = sql.join(
            cursor.tables.map((table) => sql`${table[TABLE].sqlName}`),
            sql.raw(", "),
        );
        const [row] = await this.database.all(sql`
            SELECT count(*) AS filled FROM (
                SELECT 1 FROM ${sql.relation(LOG)} AS entry
                WHERE entry.kind = 'change'
                    AND entry."table" IN (${tables})
                    AND entry.sequence > ${placeOf(cursor)}
                LIMIT ${size}
            ) AS untaken
        `);

        return LogColumn.integer(row?.["filled"]) >= size;
    }

    /** Wake the jobs reading unlogged tables at each batch of commits. */
    async #listUnlogged(signal: AbortSignal): Promise<void> {
        await this.database.log.waitUntil((committed) => {
            // wake the active jobs reading a committed table
            const at = this.#clock.now();
            for (const job of this.#jobs) {
                if (job.status === "active" && job.unlogged.some((table) => committed.has(table))) {
                    this.#wakeAt(job, at);
                }
            }

            return Promise.resolve(false);
        }, signal);
    }

    /** Mark a key due by a change or another wake. */
    #enqueue(controller: Job, key: string, at: number, by: Change | Exclude<Wake, "change">): void {
        // leave a job an update removed while its listing or pass ran
        if (controller.status === "removed") {
            return;
        }
        const { due } = controller;

        // find the due key, new without a time yet
        const known = due.get(key);
        const entry: DueKey = known ?? {
            at: Infinity,
            wake: "change",
            links: [],
            transactions: new Set(),
            changes: 0,
        };
        due.set(key, entry);

        // take the earliest time and what set it, counting a key a change made due or due sooner
        if (at < entry.at) {
            entry.at = at;
            entry.wake = typeof by === "string" ? by : "change";
            this.#order += 1;
            controller.queue.push({ controller, key, at, order: this.#order });
            if (typeof by !== "string") {
                this.#metrics.wakes.add(1, {
                    "destack.controller.name": controller.name,
                    "db.collection.name": by.table[TABLE].sqlName,
                });
            }
        }

        // count the change and note its transaction
        if (typeof by !== "string") {
            entry.changes += 1;
            if (by.transaction !== null) {
                entry.transactions.add(by.transaction);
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
        // advance the key's revision before waking so waiters registered mid-pass never miss a change
        controller.revisions.set(key, (controller.revisions.get(key) ?? 0) + 1);
        for (const resolve of controller.changes.get(key)?.splice(0) ?? []) {
            resolve();
        }
    }

    /** Wait for changes to a key after a starting revision. */
    #watchKey(controller: Job, key: string, since: number): () => Promise<void> {
        let seen = since;

        return () => {
            // resolve immediately when a change already bumped the key past what this waiter saw
            const current = controller.revisions.get(key) ?? 0;
            if (current !== seen) {
                seen = current;

                return Promise.resolve();
            }

            // otherwise wait for the key's next change
            const waiting = controller.changes;
            const { promise, resolve } = Promise.withResolvers<void>();
            waiting.set(key, [
                ...(waiting.get(key) ?? []),
                () => {
                    seen = controller.revisions.get(key) ?? seen;
                    resolve();
                },
            ]);

            return promise;
        };
    }

    /** Report whether the follow consumed every watched change, moving its cursor to the head. */
    async #isFollowed(): Promise<boolean> {
        // take a loop without logged tables as followed
        if (this.#watched.length === 0) {
            return true;
        }

        // read one watched change past the cursor
        const relists = this.#relists.signal;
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
            // relist the follow after a compaction
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                if (relists === this.#relists.signal) {
                    this.#relists.notify();
                }

                return false;
            }
            throw error;
        }
    }

    /** Start due keys and wakes, and sleep until more are due. */
    async #work(signal: AbortSignal): Promise<void> {
        // start due keys until stopped
        try {
            while (!signal.aborted) {
                // list the controllers whose earliest waiting row came due
                const round = this.#arrivals.signal;
                const at = this.#clock.now();
                const woken = this.#jobs.filter((job) => job.wake !== undefined && job.wake <= at);
                if (woken.length > 0) {
                    await Promise.all(woken.map((job) => this.#list(job, "time")));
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
                // set the wake-up due while keys are unsettled, or at the next key or wake
                else {
                    this.#busy = this.#unsettled.size === 0 ? undefined : this.#busy;

                    // leave the wake-up until every controller is listed, as an earlier key may follow
                    if (this.#isListed) {
                        const alarmed = earliest([due, this.#nextAlarm(), skipped]);
                        await this.#schedule(this.#busy ?? alarmed);
                    }

                    // log why positions stay unwritten, once per change of the reasons
                    this.#logDeferred();

                    // write what the cursors deferred once nothing runs
                    if (this.#unsettled.size === 0 && skipped === undefined) {
                        await this.#settleCursors();
                    }

                    // write the checkpoints an interval after the last ones, past the unwatched changes
                    if (
                        this.#isListed &&
                        this.#isListening &&
                        !round.aborted &&
                        this.#unsaved(this.#positionInterval).size > 0
                    ) {
                        await this.#isFollowed();
                        await this.#save(this.#unsaved(this.#positionInterval));
                    }

                    // settle idle waiters once every key and change is settled
                    if (
                        this.#idle.length > 0 &&
                        this.#isListed &&
                        this.#unsettled.size === 0 &&
                        skipped === undefined &&
                        this.#isListening &&
                        (await this.#isFollowed()) &&
                        !round.aborted
                    ) {
                        for (const waiter of this.#idle.splice(0)) {
                            waiter.resolve();
                        }
                    }

                    // sleep until the next key or wake is due
                    const delay = next === undefined ? undefined : Math.max(0, next - at);
                    await this.#sleep(delay, round, signal);
                }
            }
        } finally {
            await this.#stopRunning();
        }
    }

    /** Stop the running keys and wait for them. */
    async #stopRunning(): Promise<void> {
        // stop the running keys for an immediate retry, as a GOAWAY does
        for (const job of this.#jobs) {
            for (const [key, stop] of job.running) {
                stop.abort(
                    DatabaseError.of(
                        "CONTROL_UNAVAILABLE",
                        `the control loop is unavailable: stopping '${job.name}' at '${key}'`,
                        { retryAfter: 0 },
                    ),
                );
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
        return this.#jobs.flatMap((job) =>
            [...job.running.keys()].map((key) => `${job.name} ${key}`),
        );
    }

    /** Write what the cursors deferred, each in turn. */
    async #settleCursors(): Promise<void> {
        for (const { definition } of this.#jobs) {
            if (ControlLoop.#isCursor(definition)) {
                await definition.settle?.();
            }
        }
    }

    /** Log why the idle loop leaves some sets' positions behind the follow, once per change. */
    #logDeferred(): void {
        // list each set behind its own watched changes with the jobs that owe it a pass
        const behind = [...this.#sets.keys()].filter(
            (set) =>
                set.position !== undefined &&
                this.#continuedOf(set).length > 0 &&
                (this.#sequences.get(set.position) ?? 0) !==
                    this.#checkpointed.get(set.position)?.sequence,
        );
        const owing = behind.flatMap((set) => {
            const isFull = this.#isAboveDue(set);

            return this.#continuedOf(set).flatMap((job) => {
                const owed = [
                    ...(job.status === "active" ? [] : [job.status]),
                    ...(job.unsettled === 0 ? [] : ["unsettled"]),
                    ...(isFull && job.owing > 0 ? ["owed"] : []),
                ];

                return owed.length === 0 ? [] : [`${job.name} ${owed.join(" ")}`];
            });
        });

        // add the loop's own conditions
        const loop = [
            ...(this.#isListed ? [] : ["unlisted"]),
            ...(this.#isListening ? [] : ["unlistening"]),
        ];
        const reasons = behind.length === 0 ? [] : [...loop, ...owing];
        const deferred = reasons.join(", ");
        if (deferred !== this.#deferred) {
            this.#deferred = deferred;
            this.#instruments.log.info("destack.controller.positions.deferred", {
                "db.namespace": this.database.state.name,
                "destack.controller.sets": behind.map((set) => set.position ?? ""),
                "destack.controller.reasons": reasons,
            });
        }
    }

    /** Report whether a set's continued jobs owe more keys than a checkpoint has. */
    #isAboveDue(set: ControllerSet): boolean {
        return this.#continuedOf(set).reduce((sum, job) => sum + job.owing, 0) > MAX_DUE_KEYS;
    }

    /** Read a set's checkpoint, absent without a position, while it lists or above the due keys. */
    #checkpointOf(set: ControllerSet): (LogCursor & Checkpoint) | undefined {
        // leave a set without a position or continued jobs, and one whose jobs still list
        const { position } = set;
        const continued = this.#continuedOf(set);
        const isListed = continued.every((job) => job.status === "active" && job.unsettled === 0);
        const isLeft = !isListed || this.#isAboveDue(set);
        if (position === undefined || continued.length === 0 || isLeft) {
            return undefined;
        }

        // read the wake and the due keys of each job that has any
        const jobs = continued
            .filter((job) => job.wake !== undefined || job.owing > 0)
            .map((job) => [job.name, job.checkpoint()] as const);

        return {
            name: position,
            tables: [...new Set(continued.flatMap((job) => ControlLoop.#tables(job.definition)))],
            sequence:
                this.#sequences.get(position) ?? this.#checkpointed.get(position)?.sequence ?? 0,
            jobs: Object.fromEntries(jobs),
        };
    }

    /** Read the checkpoints that moved and were last written an interval ago or never. */
    #unsaved(interval: number): Map<ControllerSet, LogCursor & Checkpoint> {
        const unsaved = new Map<ControllerSet, LogCursor & Checkpoint>();
        for (const set of this.#sets.keys()) {
            // skip a set without a position, and one written within the interval
            const written =
                set.position === undefined ? undefined : this.#written.get(set.position);
            const isRecent = written !== undefined && this.#clock.now() - written < interval;
            const checkpoint = isRecent ? undefined : this.#checkpointOf(set);
            if (checkpoint === undefined) {
                continue;
            }

            // add one with another sequence, wake or due key than the last
            const last = this.#checkpointed.get(checkpoint.name);
            const isSame =
                last?.sequence === checkpoint.sequence &&
                JsonValue.equals(last.jobs, checkpoint.jobs);
            if (!isSame) {
                unsaved.set(set, checkpoint);
            }
        }

        return unsaved;
    }

    /** Write the checkpoints of some sets in one statement. */
    async #save(checkpoints: ReadonlyMap<ControllerSet, LogCursor & Checkpoint>): Promise<void> {
        // leave each to the instance leading every job of its set
        const led = await Promise.all(
            [...checkpoints].map(async ([set, checkpoint]) => {
                const leading = await Promise.all(
                    this.#continuedOf(set).map(async (job) => (await job.isLeading()) ?? true),
                );

                return leading.every((isLeading) => isLeading) ? [checkpoint] : [];
            }),
        );

        // write none without a statement
        const moved = led.flat();
        const [first] = moved;
        if (first === undefined) {
            return;
        }

        // move each set forward to its own sequence, holding unpassed changes by their age
        await this.database.log.forward(moved, 0);
        for (const { name, sequence, tables, jobs } of moved) {
            this.#checkpointed.set(name, {
                sequence,
                tables: tables.map((table) => table[TABLE].sqlName),
                jobs,
            });
            this.#written.set(name, this.#clock.now());
        }
    }

    /** Read the earliest wake of any controller, absent for none. */
    #nextWake(): number | undefined {
        return earliest(this.#jobs.map((job) => job.wake));
    }

    /** Read the earliest wake of a sleeping host, without the intervals of cursors. */
    #nextAlarm(): number | undefined {
        const jobs = this.#jobs.filter(({ definition }) => !ControlLoop.#isCursor(definition));

        return earliest(jobs.map((job) => job.wake));
    }

    /** Take the earliest runnable key, or the next due time. */
    #take(at: number): {
        readonly runnable?: Pass;
        readonly due?: number;
        readonly skipped?: number;
    } {
        // scan each job, skipping full controllers in O(1) without touching their queued keys
        let earliestRunnable: Due | undefined;
        let earliestDue: number | undefined;
        let earliestSkipped: number | undefined;
        for (const job of this.#jobs) {
            if (job.status === "removed" || job.due.size === 0) {
                continue;
            }
            const limit = ControlLoop.#isCursor(job.definition)
                ? 1
                : (job.definition.concurrency ?? 1);
            if (job.running.size >= limit) {
                const head = ControlLoop.#nextOf(job);
                if (head !== undefined) {
                    if (head.at > at) {
                        earliestDue =
                            earliestDue === undefined ? head.at : Math.min(earliestDue, head.at);
                    } else if (earliestSkipped === undefined || head.at < earliestSkipped) {
                        earliestSkipped = head.at;
                    }
                }
                continue;
            }

            // find this job's earliest non-running due key (at most limit running keys held aside)
            const holding: Due[] = [];
            for (
                let next = ControlLoop.#nextOf(job);
                next !== undefined;
                next = ControlLoop.#nextOf(job)
            ) {
                if (next.at > at) {
                    earliestDue =
                        earliestDue === undefined ? next.at : Math.min(earliestDue, next.at);
                    break;
                } else if (job.running.has(next.key)) {
                    job.queue.pop();
                    holding.push(next);
                    if (earliestSkipped === undefined || next.at < earliestSkipped) {
                        earliestSkipped = next.at;
                    }
                } else {
                    if (
                        earliestRunnable === undefined ||
                        DueQueue.isBefore(next, earliestRunnable)
                    ) {
                        if (earliestRunnable !== undefined) {
                            earliestRunnable.controller.queue.push(earliestRunnable);
                        }
                        job.queue.pop();
                        earliestRunnable = next;
                    }
                    break;
                }
            }
            for (const entry of holding) {
                job.queue.push(entry);
            }
        }

        // return the winning runnable key (already popped from its queue)
        if (earliestRunnable !== undefined) {
            const { controller, key } = earliestRunnable;
            const { wake, links, transactions } = found(controller.due, key);
            controller.due.delete(key);

            return {
                runnable: {
                    ...earliestRunnable,
                    wake,
                    links,
                    transactions: [...transactions],
                },
            };
        }

        return {
            ...(earliestDue === undefined ? {} : { due: earliestDue }),
            ...(earliestSkipped === undefined ? {} : { skipped: earliestSkipped }),
        };
    }

    /** Start a reconciliation or follow of a key. */
    #start(work: Pass): void {
        // start the pass counts over once the clock moves
        const at = this.#clock.now();
        if (at !== this.#instant) {
            this.#instant = at;
            this.#passes.clear();
        }

        // count the key's pass by what woke it
        const name = `${work.controller.name} ${work.key}`;
        const passes = this.#passes.get(name) ?? [];
        passes.push(work.wake);
        this.#passes.set(name, passes);

        // fail a key that keeps passing without the clock moving, which no convergence needs, naming what woke it
        if (passes.length > LIVELOCK_PASSES) {
            const counts = Map.groupBy(passes, (wake) => wake);
            const wakes = [...counts].map(([wake, each]) => `${each.length} ${wake}`);
            this.#failing.abort(
                DatabaseError.of(
                    "CONTROL_BROKEN",
                    `control loop of '${this.database.state.name}' is broken: '${name}' passed ${LIVELOCK_PASSES} times without the clock moving, woken by '${wakes.join(", ")}'`,
                ),
            );

            return;
        }

        // mark the key running with the controller aborting it
        const { running } = work.controller;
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
            work.controller.changes.delete(work.key);
            work.controller.revisions.delete(work.key);
            settle();

            // look for more work
            this.#reconciling.delete(reconciling);
            this.#wake();
        });
        this.#reconciling.add(reconciling);
    }

    /** Read a key's matching rows at the loop's time. */
    async #rows(compiled: Compiled, key: string): Promise<Select<Table>[]> {
        // match the rows of the key's fields at the loop's time
        const { controller } = compiled;
        const fields = KEY_FIELDS.parse(JSON.parse(key));
        const placeholders = this.#bound(compiled, this.#clock.now());
        const where = ControlLoop.matching(controller, fields, placeholders);

        return this.database.select().from(controller.table).where(where).limit(KEY_ROWS);
    }

    /** Build the condition of a key's rows, without those that a blocking watch leaves out. */
    static matching(
        controller: Pick<Controller, "table" | "when" | "reads">,
        fields: KeyFields,
        placeholders: Readonly<Record<string, Scalar>>,
    ): SQL | undefined {
        // match the rows of the key's fields
        const { table } = controller;
        const condition: Condition = { AND: [controller.when, Condition.equal(fields)] };
        const matches = Predicate.render(
            Condition.resolve(condition, Namespace.fields(table)),
            Predicate.bind(table, placeholders),
        );

        // leave out the rows that a matching row of a blocking watch reaches
        const blocking = (controller.reads ?? []).filter((watch) => watch.isBlocking === true);
        const left = blocking.map((watch) => {
            // match its reference to the job's row
            const watched = watch.table[TABLE];
            const reached = Object.entries(watch.on ?? {}).map(([name, column]) =>
                eq(watched.column(column), table[TABLE].column(name)),
            );
            const blocks = Predicate.render(
                Condition.resolve(watch.where ?? {}, Namespace.fields(watch.table)),
                Predicate.bind(watch.table, {}),
            );

            return sql`NOT EXISTS (SELECT 1 FROM ${watch.table} WHERE ${and(blocks, ...reached)})`;
        });

        return and(matches, ...left);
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
        this.#metrics.waits.record(
            (this.#monotonic.now() - queued) / MILLISECONDS_PER_SECOND,
            attributes,
        );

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
                {
                    duration: isFollow ? false : { attributes: woken },
                    isLasting: isFollow,
                    links: work.links,
                },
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
                this.#metrics.catchUps.record(seconds, ControlLoop.#attributes(work));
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

        return {
            "destack.controller.name": controller.name,
            "destack.controller.kind": ControlLoop.#kind(controller.definition),
        };
    }

    /** Read a definition's kind: a take, a projection, a follow or a reconcile. */
    static #kind(definition: JobDefinition): "reconcile" | "follow" | "project" | "take" {
        if (ControlLoop.#isCursor(definition)) {
            return "take";
        } else if (ControlLoop.#isProjection(definition)) {
            return "project";
        }

        return "follow" in definition ? "follow" : "reconcile";
    }

    /** Reconcile or follow one key's matching rows, retrying failures. */
    async #reconcile(work: Pass, stop: AbortController, synced: () => void): Promise<void> {
        // read the key's failures and the loop's stop
        const { controller: job, key } = work;
        const { failures } = job;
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
                    const { definition } = job;
                    if (ControlLoop.#isCursor(definition)) {
                        const later = await definition.take(reconciliation);
                        if (typeof later === "number") {
                            this.#enqueue(job, ONE_CHECKPOINT, later, "time");
                        }

                        // count the passes anew once a repeating or claimed cursor moved its checkpoint
                        const passes = this.#passes.get(`${job.name} ${key}`)?.length ?? 0;
                        if (definition.isClaimed === true || passes > 1) {
                            const checkpoint = await this.database.log.checkpoint(definition.name);
                            if (checkpoint !== this.#taken.get(definition.name)) {
                                this.#taken.set(definition.name, checkpoint);
                                this.#passes.delete(`${job.name} ${key}`);
                            }
                        }
                        if (definition.isClaimed === true) {
                            const due = await this.#readDue(definition);
                            if (due !== null) {
                                this.#enqueue(job, ONE_CHECKPOINT, due, "page");
                            }
                        }

                        return;
                    }

                    // project a projection's key from its inputs as they are now
                    if (ControlLoop.#isProjection(definition)) {
                        await definition.project(key, reconciliation);

                        return;
                    }

                    // leave a key without matching rows, capturing its change revision before reading
                    const compiled = present(job.compiled, job.name);
                    const { controller } = compiled;
                    const since = job.revisions.get(key) ?? 0;
                    const rows = await this.#rows(compiled, key);
                    if (rows.length === 0) {
                        return;
                    }

                    // follow the key, reporting once caught up
                    if ("follow" in controller) {
                        const watching = new TaskGroup(reconciliation.signal);
                        watching.run((signal) =>
                            this.#stopWhenSettled(
                                job,
                                compiled,
                                key,
                                {
                                    ...reconciliation,
                                    signal,
                                    changed: this.#watchKey(job, key, since),
                                },
                                stop,
                            ),
                        );
                        try {
                            const caughtUp = this.#caughtUp(work, synced);
                            await controller.follow(rows, {
                                ...reconciliation,
                                changed: this.#watchKey(job, key, since),
                                synced: caughtUp,
                            });
                        } catch (error) {
                            // end once stopped
                            if (error !== reconciliation.signal.reason) {
                                throw error;
                            }
                        } finally {
                            await watching.close();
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
                        this.#instruments.log.warn("destack.controller.pass.delayed", {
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
                        this.#enqueue(job, key, this.#clock.now(), "page");
                    }
                }),
            );
            failures.delete(key);
            job.outages.delete(key);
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

            // retry all but refusals
            const { count: failed, failure } = found(failures, key);
            if (!Failure.isRefusal(error)) {
                // retry a first lost race at once
                const isLostRace = failed === 1 && Failure.condition(failure) === "CONFLICT";
                const drawn = RetryPolicy.draw(`${job.name} ${key} ${failed}`);
                const backoff = isLostRace
                    ? 0
                    : RetryPolicy.interval(this.#retry, failed, () => drawn);

                // wait the backoff, at least the asked wait
                const interval = Math.max(failure.retryAfter ?? 0, backoff);
                this.#enqueue(job, key, this.#clock.now() + interval, "retry");
            }
        }
    }

    /** Stop a follow once a change leaves its key without matching rows. */
    async #stopWhenSettled(
        job: Job,
        compiled: Compiled,
        key: string,
        reconciliation: Reconciliation,
        stop: AbortController,
    ): Promise<void> {
        while (!reconciliation.signal.aborted) {
            // read the rows after a change
            await abortable(reconciliation.changed(), reconciliation.signal);
            const revision = job.revisions.get(key);
            const rows = await this.#rows(compiled, key);

            // stop without a matching row
            if (rows.length === 0) {
                stop.abort(new Error(`'${compiled.controller.name}' no longer matches '${key}'`));

                return;
            }
            // leave the change to the running follow, unless another came meanwhile
            else if (job.revisions.get(key) === revision) {
                job.due.delete(key);
                this.#wake();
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

    /** Record a key's failure and capture it once due. */
    #report(work: Due, error: unknown): void {
        // compare it with the key's reported failure
        const { controller, key } = work;
        const { failures } = controller;
        const previous = failures.get(key);
        const failure = Failure.of(error);
        const failed = (previous?.count ?? 0) + 1;
        const isRepeated =
            previous?.isReported === true &&
            previous.failure.domain === failure.domain &&
            previous.failure.reason === failure.reason &&
            previous.failure.message === failure.message;

        // capture a new failure once due
        const isReported = !isRepeated && this.#recordFailure(work, failure);
        if (isReported) {
            this.#capture(controller, key, error);
        }
        failures.set(key, { count: failed, failure, isReported: isRepeated || isReported });
    }

    /** Capture a key's failure as an error. */
    #capture(controller: Job, key: string, error: unknown): void {
        this.#instruments.captureException(error, {
            level: "error",
            isEscaped: true,
            tags: { controller: controller.name },
            attributes: { "destack.key": key },
        });
    }

    /** Record a key's failure, returning whether it is due a report. */
    #recordFailure(work: Due, failure: Failure): boolean {
        // report other failures at once
        const outages = work.controller.outages;
        if (!Failure.isTransient(failure)) {
            outages.delete(work.key);

            return true;
        }

        // report a transient failure once it lasts
        const outage = outages.get(work.key) ?? new Outage(this.#clock, this.#transientFor);
        outages.set(work.key, outage);
        outage.fail();

        return outage.isLasting;
    }

    /** Reconcile a key while the loop leads its controller. */
    async #locked(
        work: Pass,
        stopped: AbortSignal,
        reconcile: (reconciliation: Reconciliation) => Promise<void>,
    ): Promise<void> {
        // read the watermarks the writes follow
        // NOTE #Incomplete: a key its listing made due follows none, such as after a restart
        const after = await this.database.log.after(work.transactions);

        // wait for the key's changes while it reconciles
        const since = work.controller.revisions.get(work.key) ?? 0;
        const changed = this.#watchKey(work.controller, work.key, since);

        // reconcile without a lock
        const holder = this.#holder;
        if (holder === undefined) {
            return reconcile({ key: work.key, signal: stopped, changed, after });
        }

        // lead the controller, its keys sharing one take of its lock, counting the releases since
        const { controller, key } = work;
        const { releases } = controller;
        let { leading } = controller;
        if (leading === undefined) {
            // take it once a release of a removed job of its name ends
            const name = ControlLoop.#lockName(controller);
            const releasing = this.#releasing.get(name);
            leading =
                releasing === undefined
                    ? holder.take(name)
                    : releasing.then(() => holder.take(name));
            controller.leading = leading;
        }

        // take the lock again at the next pass unless the loop leads
        let isLeading = false;
        try {
            isLeading = await leading;
        } finally {
            if (!isLeading && controller.leading === leading) {
                controller.leading = undefined;
            }
        }

        // run the key once the loop leads, else after another holder releases
        if (!isLeading) {
            // wait for the next release
            if (controller.releases === releases) {
                controller.waiting.add(key);
            }
            // take the lock again at once after a release during the take
            else {
                this.#enqueue(controller, key, this.#clock.now(), "release");
            }

            return undefined;
        }

        return reconcile({ key: work.key, signal: stopped, changed, after });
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

    /** Find a job's earliest due key, dropping superseded heap entries. */
    static #nextOf(job: Job): Due | undefined {
        for (let next = job.queue.peek(); next !== undefined; next = job.queue.peek()) {
            if (job.due.get(next.key)?.at === next.at) {
                return next;
            }
            job.queue.pop();
        }

        return undefined;
    }

    /** Wake the worker for work that arrived, at once when it sleeps or after its current look. */
    #wake(): void {
        this.#arrivals.notify();
    }

    /** Sleep for a delay or until work arrives. */
    async #sleep(
        delay: number | undefined,
        round: AbortSignal,
        signal: AbortSignal,
    ): Promise<void> {
        // wake at the clock's due time, or on work or stop
        const waking = AbortSignal.any([signal, round]);
        try {
            await (delay === undefined ? waitAborted(waking) : this.#clock.sleep(delay, waking));
        } catch (error) {
            // end the sleep on a wake
            if (error !== round.reason) {
                throw error;
            }
        }
    }

    /** Run the keys waiting for some released locks again, or for every lock. */
    #requeueWaiting(released: ReadonlySet<string> | "every"): void {
        // run again the keys of the released locks, or of every lock once a holder stopped
        const jobs = this.#jobs.filter(
            (job) => released === "every" || released.has(ControlLoop.#lockName(job)),
        );
        for (const job of jobs) {
            // log the keys run again
            job.releases += 1;
            if (job.waiting.size > 0) {
                this.#instruments.log.info("destack.controller.requeued", {
                    "db.namespace": this.database.state.name,
                    "destack.controller.name": job.name,
                    "destack.controller.keys": [...job.waiting],
                });
            }
            for (const key of job.waiting) {
                this.#enqueue(job, key, this.#clock.now(), "release");
            }
            job.waiting.clear();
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

/** Whether a job runs: active, waiting for its set's activation, or removed by an update. */
type JobStatus = "active" | "inactive" | "removed";

/** One job of a loop across updates: one identity, run by its latest definition. */
class Job {
    /** Its set's position, kind, name, own tables and key fields. */
    readonly identity: string;
    /** Its latest definition. */
    definition: JobDefinition;
    /** Its latest definition compiled, null for a cursor or a projection. */
    compiled: Compiled | null = null;
    /** Whether it runs. */
    status: JobStatus = "active";
    /** The unlogged tables it reads. */
    unlogged: readonly string[] = [];

    /** Its due keys. */
    readonly due = new Map<string, DueKey>();
    /** Its due keys in a min-heap by due time. */
    readonly queue = new DueQueue();
    /** The SQL names of every table whose changes can wake this job. */
    watchedTables: ReadonlySet<string>;
    /** Its running keys with their abort controllers. */
    readonly running = new Map<string, AbortController>();
    /** The waiters for a change of each running key. */
    readonly changes = new Map<string, (() => void)[]>();
    /** The change revision of each running key, bumped on every notification. */
    readonly revisions = new Map<string, number>();
    /** The consecutive failures by key. */
    readonly failures = new Map<string, Backoff>();
    /** The outages by key, of transient failures. */
    readonly outages = new Map<string, Outage>();

    /** Whether the loop leads it, settled once its lock is taken or refused, absent before. */
    leading: Promise<boolean> | undefined = undefined;
    /** The keys waiting for another holder's lock, run again once it releases or stops. */
    readonly waiting = new Set<string>();
    /** The activations and listings in flight, which may still add keys. */
    unsettled = 0;
    /** The count of its lock's releases by other holders, which a refused take compares. */
    releases = 0;
    /** Its latest listing, awaited by the next one. */
    listing: Promise<void> = Promise.resolve();
    /** When it lists its rows again as the earliest waiting one comes due, absent for never. */
    wake: number | undefined = undefined;
    /** The time of the last listing of its matching keys, absent before one. */
    listedAt: number | undefined = undefined;

    /** Take a job's identity and first definition. */
    constructor(identity: string, definition: JobDefinition) {
        this.identity = identity;
        this.definition = definition;
        this.watchedTables = Job.tablesOf(definition);
    }

    /** Read whether the loop leads it, false after a failed take. */
    async isLeading(): Promise<boolean | undefined> {
        return await this.leading?.catch(() => false);
    }

    /** Collect the SQL names of every table whose changes can wake a job. */
    static tablesOf(definition: JobDefinition): ReadonlySet<string> {
        // cursors read their declared tables
        if ("take" in definition) {
            return new Set(definition.tables.map((table) => table[TABLE].sqlName));
        }
        // projections watch their read tables
        else if ("project" in definition) {
            return new Set((definition.reads ?? []).map((watch) => watch.table[TABLE].sqlName));
        }
        // controllers watch their own table and any read tables
        else {
            return new Set([
                definition.table[TABLE].sqlName,
                ...(definition.reads ?? []).map((watch) => watch.table[TABLE].sqlName),
            ]);
        }
    }

    /** The job's name in reports and locks. */
    get name(): string {
        return this.definition.name;
    }

    /** Count the keys it owes by its largest set, as a failed key is mostly due or running. */
    get owing(): number {
        return Math.max(this.due.size + this.running.size, this.failures.size, this.waiting.size);
    }

    /** Read its wake and the keys it owes a pass, as a checkpoint has them. */
    checkpoint(): Checkpoint["jobs"][string] {
        const started = [...this.running.keys(), ...this.failures.keys(), ...this.waiting];

        return {
            ...(this.wake === undefined ? {} : { wake: this.wake }),
            due: Object.fromEntries([
                ...started.map((key) => [key, 0] as const),
                ...[...this.due].map(([key, { at }]) => [key, at] as const),
            ]),
        };
    }
}

/** One key due at a time. */
interface Due {
    /** The controller or cursor working on the key. */
    readonly controller: Job;
    /** The key. */
    readonly key: string;
    /** The time the key is due at, in UTC epoch milliseconds. */
    readonly at: number;
    /** The monotonic enqueue order for deterministic tie-breaking across jobs. */
    readonly order: number;
}

/** One pass of a job over a key taken from the due keys, with what made the key due. */
interface Pass extends Due {
    /** What set the time the key was due at. */
    readonly wake: Wake;
    /** The spans of the transactions whose changes made the key due. */
    readonly links: readonly Link[];
    /** The transactions that made the key due. */
    readonly transactions: readonly string[];
}

/** Due keys in a binary min-heap by due time. */
class DueQueue {
    /** The heap. */
    readonly #heap: Due[] = [];

    /** Report whether an entry goes before another: by time, then by its place in line. */
    static isBefore(entry: Due, other: Due): boolean {
        return entry.at < other.at || (entry.at === other.at && entry.order < other.order);
    }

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
            if (!DueQueue.isBefore(below, above)) {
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
            if (left < heap.length && DueQueue.isBefore(nth(heap, left), nth(heap, smallest))) {
                smallest = left;
            }
            if (right < heap.length && DueQueue.isBefore(nth(heap, right), nth(heap, smallest))) {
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

/** Select the sequence a cursor's checkpoint is at, before every change while it is unplaced. */
function placeOf(cursor: Cursor): SQL {
    return sql`coalesce(
        (SELECT place.sequence FROM ${sql.relation(LOG_CHECKPOINT)} AS place WHERE place.name = ${cursor.name}),
        -1
    )`;
}
