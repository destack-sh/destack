import { nth, found, present } from "@destack/schema";
import {
    and,
    Key,
    TABLE,
    type Table,
    Condition,
    Order,
    DatabaseError,
    type Row,
    describeLog,
    Change,
    LogPosition,
    type LogTransaction,
    type Watermark,
} from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { SyncError } from "../error/error.ts";
import type { Page, RowChange } from "../query/page.ts";
import type { Encoding } from "../dataflow/sink.ts";
import type { Query, Item } from "../query/query.ts";
import { Deadline, QueryTime } from "../query/time.ts";
import type { AggregateGroup } from "../query/aggregate.ts";
import { Node } from "../query/node.ts";
import { EVERY_SCOPE, EVERYONE, type Audience, Watch } from "./audience.ts";
import { Evaluation } from "./evaluation.ts";
import { Stream, type StreamRequest } from "./stream.ts";
import {
    type RequestKey,
    Subscription,
    type SubscriptionRequest,
    subscriptionTable,
} from "../replica/publication.ts";
import type { Upstream } from "../dataflow/upstream.ts";
import { Dataflow, type DataflowInspection } from "../dataflow/dataflow.ts";
import { PAGE_SIZE } from "../dataflow/selection.ts";
import { Run } from "../dataflow/run.ts";
import { Memo, type RunCache, type Window } from "../dataflow/cache.ts";
import { Cache, Clock, Notify, type Scheduler, Telemetry, abortable } from "@destack/environment";

/** The default count of recent changes a feed stores in memory. */
const FEED_CHANGES = 10_000;

/** The default subscriber limit of a feed. */
const FEED_SUBSCRIBERS = 1000;

/** The default count of rows and groups one evaluation knows. */
const CAPACITY = 100_000;

/** The recent log sequences whose reads and encodings the memos store for subscribers to share. */
const MEMO_SEQUENCES = 8;

/** The most characters of rows for lookups: 256 rows of 2 KB, 2 MB for 4 spaces. */
const ROW_CHARACTERS = 512 * 1024;

/** The default wait before a caught-up stream repeats its position, in milliseconds. */
const HEARTBEAT_MILLISECONDS = 10_000;

/** The materialized dataflows reads share beside those of the running watches. */
const SHARED_DATAFLOWS = 64;

/** How long a shared dataflow outlives its last read: one minute. */
const SHARED_MILLISECONDS = 60_000;

/** The rows of one capture page across tables: 500 rows of about 500 B make a page near 250 KB. */
const CAPTURE_ROWS = 500;

/** One database's log, read once per commit and served to every subscriber. */
export class Feed implements RunCache {
    /** The database whose log the feed reads. */
    readonly database: DatabaseConnection;
    /** The logged tables subscribers may read, more as they are declared. */
    #tables: readonly Table[];
    /** Aborts once other tables replace some of its tables. */
    #replacing: AbortController;
    /** The subscriber limit. */
    readonly #limit: number;
    /** The requests streams follow, each with its handlers, by its key's name. */
    readonly #requests = new Map<string, FollowedRequest>();
    /** Stops the request watch once no stream follows a request. */
    #requesting: AbortController | undefined;
    /** The request watch, settling once stopped. */
    #requested: Promise<void> | undefined;
    /** The most rows and groups one evaluation knows. */
    readonly capacity: number;
    /** The most rows one page of a snapshot or a catch-up reads. */
    readonly pageSize: number;
    /** The count of recent changes stored in memory. */
    readonly #memory: number;
    /** The wait before a caught-up stream repeats its position, in milliseconds. */
    readonly heartbeat: number;
    /** What a replica knows of its source. */
    readonly upstream: Upstream | undefined;
    /** The beats of the caught-up streams. */
    readonly beats = new Notify();
    /** The watches deciding a commit, each from its first result on. */
    readonly #deciding = new Set<object>();
    /** The latest sequence every watch decided. */
    #settled = -1;
    /** The listeners told once every watch decided a commit. */
    readonly #listeners = new Set<() => void>();
    /** The recent changes in commit order. */
    #changes: Change[];
    /** The sequence before the oldest stored change. */
    #start: number;
    /** The sequence from which tables declared mid-reading are stored in memory, by SQL name. */
    readonly #lateStarts: Map<string, number>;
    /** Settles once the current reading initializes its start position. */
    #ready: Promise<void> | undefined;
    /** The sequence the stored changes arrive at, below zero before reading. */
    #sequence: number;
    /** The log and epoch the feed follows, absent while it reads none. */
    #followed: Pick<LogPosition, "log" | "epoch"> | undefined;
    /** The subscribers waiting for the feed to pass a sequence. */
    readonly #waiting: Set<() => void>;
    /** The last sequence that changed each scope, and any scope. */
    readonly #touchedScopes: Map<string, number>;
    /** The last sequence that changed each table in each scope, and in any scope. */
    readonly #touchedTables: Map<string, Map<string, number>>;
    /** The subscribers waiting for a change of a table in a scope, or in any scope, by route. */
    readonly #routes: Map<string, Set<() => void>>;
    /** The subscriber count. */
    #subscribers: number;
    /** Stop reading after the last subscriber. */
    #reading: AbortController | undefined;
    /** The failure that stopped reading. */
    #failure: Error | undefined;
    /** The shared evaluations by key. */
    readonly #evaluations: Map<string, Evaluation>;
    /** Each shared evaluation's key and the streams sharing it. */
    readonly #shares: Map<Evaluation, { key: string; readonly streams: Set<Stream> }>;
    /** The materialized dataflows reads share, by key, least recently read first. */
    readonly #shared = new Map<string, SharedDataflow>();
    /** The number of running watches of each shared dataflow, by key. */
    readonly #watches = new Map<string, number>();
    /** The last use of each shared dataflow, which the next use waits for. */
    readonly #uses = new Map<string, Promise<void>>();
    /** The snapshots of recent positions, by sequence and epoch. */
    readonly #snapshots = new Memo<Snapshot>(MEMO_SEQUENCES);
    /** The rows that lookups of those snapshots read. */
    readonly #rows: Cache<readonly Row[]>;
    /** The shared ordered windows by sequence and key. */
    readonly windows: Memo<Promise<Window>>;
    /** The shared encodings by sequence and key. */
    readonly encodings: Memo<Encoding>;

    /** Serve a database's logged tables within the limits. */
    constructor(
        database: DatabaseConnection,
        tables: readonly Table[],
        options: {
            readonly subscribers?: number;
            readonly capacity?: number;
            readonly pageSize?: number;
            readonly changes?: number;
            readonly upstream?: Upstream;
            readonly heartbeat?: number;
        } = {},
    ) {
        // start with empty state
        this.#changes = [];
        this.#start = Number.POSITIVE_INFINITY;
        this.#lateStarts = new Map<string, number>();
        this.#sequence = -1;
        this.#followed = undefined;
        this.#waiting = new Set<() => void>();
        this.#touchedScopes = new Map<string, number>();
        this.#touchedTables = new Map<string, Map<string, number>>();
        this.#routes = new Map<string, Set<() => void>>();
        this.#subscribers = 0;
        this.#evaluations = new Map<string, Evaluation>();

        // start the rest of the state empty
        this.#shares = new Map<Evaluation, { key: string; readonly streams: Set<Stream> }>();
        this.#rows = new Cache({
            name: "feed_rows",
            capacity: ROW_CHARACTERS,
            weigh: Feed.#weigh,
            telemetry: database.state.environment.telemetry,
        });
        this.windows = new Memo<Promise<Window>>(MEMO_SEQUENCES);
        this.encodings = new Memo<Encoding>(MEMO_SEQUENCES);

        // store the logged tables and the limits
        this.database = database;
        this.upstream = options.upstream;
        this.#tables = Feed.#loggedTables(database, tables);
        this.#replacing = new AbortController();
        this.#limit = options.subscribers ?? FEED_SUBSCRIBERS;
        this.capacity = options.capacity ?? CAPACITY;
        this.pageSize = options.pageSize ?? PAGE_SIZE;
        this.#memory = options.changes ?? FEED_CHANGES;
        this.heartbeat = options.heartbeat ?? HEARTBEAT_MILLISECONDS;
    }

    /** Aborts once other tables replace some of its tables. */
    get replacing(): AbortSignal {
        return this.#replacing.signal;
    }

    /** Report whether the feed still reads every table of an evaluation or a dataflow. */
    reads({ nodes }: Pick<Evaluation | Dataflow, "nodes">): boolean {
        return nodes.every((node) => this.#tables.includes(node.table));
    }

    /** The logged tables subscribers may read, one per name. */
    get tables(): readonly Table[] {
        return this.#tables;
    }

    /** The database's clock, which the feed's streams and decisions run at. */
    get clock(): Clock {
        return this.database.state.clock;
    }

    /** The database's scheduler, which the feed's streams and decisions yield on. */
    get scheduler(): Scheduler {
        return this.database.state.environment.scheduler;
    }

    /** Beat at each heartbeat of the feed's clock until the reading stops. */
    async #beat(signal: AbortSignal): Promise<void> {
        for (;;) {
            await this.clock.sleep(this.heartbeat, signal);
            this.beat();
        }
    }

    /** Make every caught-up stream publish its position now, as each heartbeat does. */
    beat(): void {
        // notify the caught-up streams
        this.beats.notify();
    }

    /** Describe the feed. */
    inspect(): FeedInspection {
        return {
            sequence: this.#sequence,
            changes: this.#changes.length,
            subscribers: this.#subscribers,
            limit: this.#limit,
            capacity: this.capacity,
            evaluations: [...this.#shares].map(([evaluation, share]) => ({
                streams: share.streams.size,
                dataflows: evaluation.inspect(),
            })),
        };
    }

    /** Report whether every watch decided a commit and its results are taken, as without any. */
    isSettled(sequence: number): boolean {
        return (
            this.#reading === undefined || this.#failure !== undefined || this.#settled >= sequence
        );
    }

    /** Listen to the watches deciding each commit, until stopped. */
    listen(listener: () => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    /** Tell the listeners once no watch decides the commits read so far. */
    #settle(): void {
        if (this.#deciding.size === 0 && this.#sequence > this.#settled) {
            this.#settled = this.#sequence;
            this.#tell();
        }
    }

    /** Tell each listener that the feed settled, or stopped reading. */
    #tell(): void {
        for (const listener of this.#listeners) {
            listener();
        }
    }

    /** The sequence the feed read the log up to. */
    get sequence(): number {
        return this.#sequence;
    }

    /** Follow queries from a position for an audience. */
    async *subscribe(
        queries: Readonly<Record<string, Query>>,
        after: LogPosition | undefined,
        signal: AbortSignal,
        options: FeedOptions = {},
    ): AsyncGenerator<Page> {
        // refuse a feed with an upstream, whose groups are only known as of now
        if (this.upstream !== undefined) {
            throw new TypeError("a feed with an upstream serves watches alone");
        }

        // resolve the queries
        const audience = options.audience ?? EVERYONE;
        const stream = new Stream(this, queries, audience, options);

        // refuse subscribers beyond the limit, then hand the caller its stream
        if (this.#subscribers >= this.#limit) {
            throw SyncError.of(
                "FEED_UNAVAILABLE",
                `feed is unavailable: at its limit of ${this.#limit} subscribers`,
            );
        }
        options.opened?.(stream);
        this.#join();
        try {
            yield* stream.run(after, signal, options);
        } finally {
            this.#leave();
            options.closed?.(stream);
        }
    }

    /** Read all columns of the queries' rows in one transaction, encrypted ones as ciphertext. */
    async *capture(
        queries: Readonly<Record<string, Query>>,
        signal: AbortSignal,
        options: {
            readonly seal?: (table: Table, row: Row) => Promise<Row>;
        } = {},
    ): AsyncGenerator<Page> {
        // read in one transaction, handing each page over before reading the next
        const handoff = new Handoff<Page>();
        const reading = this.database
            .transaction(
                async (transaction) => {
                    for await (const page of Feed.#pages(transaction, queries, options.seal)) {
                        await handoff.give(page);
                    }
                    handoff.end();
                },
                { isReadOnly: true, isolationLevel: "repeatable read", signal },
            )
            .catch((error: unknown) => handoff.fail(error));
        try {
            yield* handoff.take();
        } finally {
            handoff.end();
            await reading;
        }
    }

    /** Read every column of some queries' rows as one snapshot run of pages across tables. */
    static async *#pages(
        database: DatabaseConnection,
        queries: Readonly<Record<string, Query>>,
        seal: ((table: Table, row: Row) => Promise<Row>) | undefined,
    ): AsyncGenerator<Page> {
        // read the queries in order into pages of rows across tables
        const position = await database.log.position();
        let changes: RowChange[] = [];
        let isFirst = true;
        for (const query of Object.values(queries)) {
            for await (const rows of Feed.#capture(database, query)) {
                // seal the rows
                const sealed =
                    seal === undefined
                        ? rows
                        : await Promise.all(rows.map((row) => seal(query.table, row)));
                const table = query.table[TABLE].ciphertext;
                let rest = sealed.map((row) => Feed.#captured(table, row));

                // fill the page, sending a full one once more rows follow it
                while (rest.length > 0) {
                    // send the full page
                    if (changes.length === CAPTURE_ROWS) {
                        yield { reset: isFirst, complete: false, changes, position };
                        isFirst = false;
                        changes = [];
                    }

                    // take the rows the page has room for
                    const room = CAPTURE_ROWS - changes.length;
                    changes.push(...rest.slice(0, room));
                    rest = rest.slice(room);
                }
            }
        }

        // complete the run with the last page
        yield { reset: isFirst, complete: true, changes, position };
    }

    /** Read one query's rows in key order a page at a time. */
    static async *#capture(
        database: DatabaseConnection,
        query: Query,
    ): AsyncGenerator<readonly Row[]> {
        // refuse a query the capture cannot read whole
        if (query.with !== undefined) {
            throw SyncError.of(
                "SCOPE_INVALID",
                `table '${query.table[TABLE].name}' is invalid: a capture cannot read tables across scopes`,
            );
        }
        const table = query.table[TABLE].ciphertext;
        const order = Order.complete([], table);
        const where = Condition.render(
            { AND: [Node.scoped(query.scopes), query.where ?? {}] },
            table,
        );
        let last: Row | undefined;
        do {
            // read the next page of the table's rows
            const rows: readonly Row[] = await database
                .select()
                .from(table)
                .where(and(where, last === undefined ? undefined : Order.after(order, table, last)))
                .orderBy(...Order.render(order, table))
                .limit(CAPTURE_ROWS);
            last = rows.length === CAPTURE_ROWS ? rows.at(-1) : undefined;
            yield rows;
        } while (last !== undefined);
    }

    /** Use the shared dataflow of queries for an audience at the latest commit, alone. */
    read<Value>(
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        start: { readonly row: Row; readonly cursor: string } | undefined,
        use: (dataflow: Dataflow) => Promise<Value>,
    ): Promise<Value> {
        // read at the log's committed head, which the feed may not have read yet
        const committed = () => this.database.log.position();
        const key = Feed.#sharedKey(queries, audience, start?.cursor);

        return this.#useShared(key, queries, audience, start, committed, async (shared) =>
            use(shared.dataflow),
        );
    }

    /** Build the key of the shared dataflow of queries for an audience, from a cursor on. */
    static #sharedKey(
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        cursor = "",
    ): string {
        return `${Dataflow.describe(queries)}\n${audience.key}\n${cursor}`;
    }

    /** Use the shared dataflow under a key at a head, one use of it at a time. */
    #useShared<Value>(
        key: string,
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        start: { readonly row: Row; readonly cursor: string } | undefined,
        head: () => Promise<LogPosition>,
        use: (shared: SharedDataflow) => Promise<Value>,
    ): Promise<Value> {
        // run after the earlier uses of the same dataflow, as stepping and reading change it
        const earlier = this.#uses.get(key) ?? Promise.resolve();
        const running = earlier.then(async () =>
            use(await this.#readShared(key, queries, audience, start, await head())),
        );
        const settled = running.then(
            () => undefined,
            () => undefined,
        );
        this.#uses.set(key, settled);
        settled
            .then(() => {
                if (this.#uses.get(key) === settled) {
                    this.#uses.delete(key);
                }
            })
            .catch(reportError);

        return running;
    }

    /** Take the shared dataflow under a key at a head, loading it once. */
    async #readShared(
        key: string,
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        start: { readonly row: Row; readonly cursor: string } | undefined,
        head: LogPosition,
    ): Promise<SharedDataflow> {
        // take the shared dataflow while its audience's decisions stand, else load one at the head
        const now = this.clock.now();
        const known = this.#shared.get(key);
        this.#shared.delete(key);
        const isStanding = known !== undefined && (known.until === undefined || now < known.until);
        const shared =
            known !== undefined && isStanding && (await this.#stepShared(known, head))
                ? known
                : await this.#loadShared(queries, audience, start?.row, head);

        // store it as the most recently read, dropping the oldest unwatched ones past the bounds
        shared.readAt = now;
        this.#shared.set(key, shared);
        for (const [oldest, entry] of this.#shared) {
            const unwatched = this.#shared.size - this.#watches.size;
            const isFresh = now - entry.readAt < SHARED_MILLISECONDS;
            if (unwatched <= 0 || (unwatched <= SHARED_DATAFLOWS && isFresh)) {
                break;
            }
            if (!this.#watches.has(oldest)) {
                this.#shared.delete(oldest);
            }
        }

        return shared;
    }

    /** Count one more or one less running watch of the shared dataflow under a key. */
    #countWatch(key: string, change: 1 | -1): void {
        const count = (this.#watches.get(key) ?? 0) + change;
        if (count === 0) {
            this.#watches.delete(key);
        } else {
            this.#watches.set(key, count);
        }
    }

    /** Load a materialized dataflow of queries for an audience at a head. */
    async #loadShared(
        queries: Readonly<Record<string, Query>>,
        audience: Audience,
        start: Row | undefined,
        head: LogPosition,
    ): Promise<SharedDataflow> {
        // bind exact times
        const now = this.clock.now();
        const schedules: QueryTime[] = [];
        const bound: Record<string, Query> = {};
        for (const [name, query] of Object.entries(queries)) {
            const schedule = QueryTime.of(query, now);
            if (schedule !== undefined) {
                schedules.push(schedule);
                bound[name] = schedule.bound;
            } else {
                bound[name] = query;
            }
        }

        // compile the queries, then select their rows at the head
        const dataflow = new Dataflow(bound, {
            audience,
            database: this.database,
            ...(this.upstream === undefined ? {} : { upstream: this.upstream }),
            changesThrough: (watches, after, through, reader) =>
                this.changesThrough(watches, after, through, reader),
            isMaterialized: true,
            capacity: this.capacity,
            pageSize: this.pageSize,
        });
        await dataflow.load(new Run(this.database, head, audience, [], this), start);

        return {
            dataflow,
            audience,
            schedules,
            until: await QueryTime.earliest(this.database, schedules, await audience.until()),
            changed: head.sequence,
            readAt: 0,
        };
    }

    /** Step a shared dataflow through the changes up to the head, false when it cannot. */
    async #stepShared(shared: SharedDataflow, head: LogPosition): Promise<boolean> {
        // require the tables the feed reads now
        const { dataflow, audience } = shared;
        if (!this.reads(dataflow)) {
            return false;
        }

        // require a position of the head's log and epoch
        const position = dataflow.position;
        if (position === undefined || position.log !== head.log || position.epoch !== head.epoch) {
            return false;
        }

        // leave a dataflow that a read already moved past this head
        if (position.sequence >= head.sequence) {
            return true;
        }

        // read the watched changes since: the dataflow's rows and its audience's deciding rows
        const changes = await this.changesThrough(
            dataflow.watches(),
            position.sequence,
            head.sequence,
            this.database,
        );
        if (changes === undefined) {
            return false;
        }
        // load again after a change of a row its decisions read beyond its own rows, which it decides as it steps
        const own = new Set(dataflow.nodes.map((node) => node.table));
        const watches = audience.watches(own);
        const isDeciding = (change: Change) =>
            !own.has(change.table) && Watch.matches(watches, change);
        if (changes.some(isDeciding)) {
            return false;
        }
        // step through the rows' changes, noting when they changed the selected rows or groups
        else if (changes.length > 0) {
            const run = new Run(this.database, head, audience, changes, this);
            await dataflow.step(run);
            if (run.patch.rows.size > 0 || run.patch.results.size > 0) {
                shared.changed = head.sequence;
            }
            if (shared.schedules.length > 0) {
                const changedTables = new Set(changes.map((change) => change.table));
                for (const schedule of shared.schedules) {
                    schedule.invalidate(changedTables);
                }
                shared.until = await QueryTime.earliest(
                    this.database,
                    shared.schedules,
                    await audience.until(),
                );
            }
        }

        // move to the head
        dataflow.advance(head);

        return true;
    }

    /** Read the position the feed read the log up to, else the log's head while it reads none. */
    async #head(): Promise<LogPosition> {
        const followed = this.#followed;

        return followed === undefined
            ? await this.database.log.position()
            : { ...followed, sequence: this.#sequence };
    }

    /** Follow one query's items for an audience at each position until the signal aborts. */
    watch(
        name: string,
        query: Query,
        audience: Audience,
        signal: AbortSignal,
    ): AsyncGenerator<{ readonly value: readonly Item[]; readonly position: LogPosition }> {
        return this.#watched(name, query, audience, signal, (dataflow) => dataflow.read(name));
    }

    /** Follow an aggregate query's groups for an audience at each position until aborted. */
    watchResults(
        name: string,
        query: Query,
        audience: Audience,
        signal: AbortSignal,
    ): AsyncGenerator<{
        readonly value: readonly AggregateGroup[];
        readonly position: LogPosition;
    }> {
        return this.#watched(name, query, audience, signal, (dataflow) => dataflow.results(name));
    }

    /** Follow one query's result through the shared dataflow, deciding at each change or beat. */
    async *#watched<Result>(
        name: string,
        query: Query,
        audience: Audience,
        signal: AbortSignal,
        resultOf: (dataflow: Dataflow) => Promise<Result>,
    ): AsyncGenerator<{ readonly value: Result; readonly position: LogPosition }> {
        // refuse watchers beyond the limit
        if (this.#subscribers >= this.#limit) {
            throw SyncError.of(
                "FEED_UNAVAILABLE",
                `feed is unavailable: at its limit of ${this.#limit} subscribers`,
            );
        }
        this.#join();
        const watch = {};
        const queries = { [name]: query };
        let key: string | undefined;
        try {
            let last:
                | {
                      readonly dataflow: Dataflow;
                      readonly changed: number;
                      readonly value: Result;
                      readonly position: LogPosition;
                  }
                | undefined;
            while (!signal.aborted) {
                // decide first at the committed head, then at the feed's head
                const since = last?.changed;
                const previousDataflow = last?.dataflow;
                const beats = this.beats.signal;

                // decide by the audience's access at the position
                const head =
                    last === undefined ? await this.database.log.position() : await this.#head();
                await audience.refresh(head);

                // watch the dataflow of its audience, another one once the access changed
                const current = Feed.#sharedKey(queries, audience);
                if (current !== key) {
                    this.#countWatch(current, 1);
                    if (key !== undefined) {
                        this.#countWatch(key, -1);
                    }
                    key = current;
                }

                // read the result on change
                const read = await this.#useShared(
                    key,
                    queries,
                    audience,
                    undefined,
                    async () => head,
                    async (shared) => ({
                        dataflow: shared.dataflow,
                        changed: shared.changed,
                        until: shared.until,
                        position: present(shared.dataflow.position, "the dataflow's position"),
                        watches: shared.dataflow.watches(),
                        result:
                            since === undefined ||
                            shared.changed > since ||
                            shared.dataflow !== previousDataflow
                                ? { value: await resultOf(shared.dataflow) }
                                : undefined,
                    }),
                );

                // yield a changed result, or the same result again at a later position
                const isMoved =
                    last !== undefined && read.position.sequence > last.position.sequence;
                if (read.result !== undefined || isMoved) {
                    const value =
                        read.result === undefined
                            ? present(last, "the last result").value
                            : read.result.value;
                    last = {
                        dataflow: read.dataflow,
                        changed: read.changed,
                        value,
                        position: read.position,
                    };
                    yield { value, position: read.position };
                }

                // wait for a change, deadline or beat
                const deadline =
                    read.until === undefined ? undefined : new Deadline(this.clock, read.until);
                try {
                    const signals =
                        deadline === undefined ? [signal, beats] : [signal, beats, deadline.signal];
                    await this.next(read.position.sequence, signals, {
                        watches: read.watches,
                        watch,
                    });
                } finally {
                    deadline?.stop();
                }
            }
            signal.throwIfAborted();
        } finally {
            if (key !== undefined) {
                this.#countWatch(key, -1);
            }
            this.#deciding.delete(watch);
            this.#settle();
            this.#leave();
        }
    }

    /** Report whether watched tables and scopes may have changed after a sequence. */
    isChanged(watches: readonly Watch[], sequence: number): boolean {
        return !this.#covers(watches, sequence) || this.#matchesTable(watches, sequence);
    }

    /** Read the watched changes after a sequence, absent once compacted. */
    async changes(
        watches: readonly Watch[],
        sequence: number,
    ): Promise<{ readonly changes: readonly Change[]; readonly sequence: number } | undefined> {
        // answer no changes from the routes when none of the watched tables and scopes changed
        if (!this.isChanged(watches, sequence)) {
            return { changes: [], sequence: Math.max(sequence, this.#sequence) };
        }
        // read stored changes from memory
        else if (this.#covers(watches, sequence)) {
            return {
                changes: this.#changes
                    .slice(this.#after(sequence))
                    .filter((change) => Watch.matches(watches, change)),
                sequence: Math.max(sequence, this.#sequence),
            };
        }

        return this.#logged(watches, sequence, this.database);
    }

    /** Read the watched changes between two sequences, absent once compacted. */
    async changesThrough(
        watches: readonly Watch[],
        after: number,
        through: number,
        reader: DatabaseConnection,
    ): Promise<Change[] | undefined> {
        const changes: Change[] = [];
        for (let sequence = after; sequence < through;) {
            // read from memory or a page of the log
            const read =
                this.#covers(watches, sequence) && this.#sequence > sequence
                    ? await this.changes(watches, sequence)
                    : await this.#logged(watches, sequence, reader);
            if (read === undefined) {
                return undefined;
            } else if (read.sequence <= sequence) {
                throw new TypeError(`log ends at ${read.sequence}, before '${through}'`);
            }

            // take the changes up to the end sequence
            changes.push(...read.changes.filter((change) => change.sequence <= through));
            sequence = read.sequence;
        }

        return changes;
    }

    /** Read a page of watched changes from the log, absent once compacted. */
    async #logged(
        watches: readonly Watch[],
        sequence: number,
        reader: DatabaseConnection,
    ): Promise<{ readonly changes: readonly Change[]; readonly sequence: number } | undefined> {
        const scopes = Watch.scopes(watches);
        try {
            const read = await reader.log.read({
                tables: [...new Set(watches.map((entry) => entry.table))],
                after: sequence,
                ...(scopes === undefined ? {} : { scopes }),
            });

            return {
                changes: read.changes.filter((change) => Watch.matches(watches, change)),
                sequence: read.sequence,
            };
        } catch (error) {
            if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        }
    }

    /** Read the begin entries of some transactions via the connection's shared log cache. */
    async transactions(transactions: readonly string[]): Promise<LogTransaction[]> {
        if (transactions.length === 0) {
            return [];
        }
        const entries = await this.database.log.transactions(transactions);
        const unique = [...new Set(transactions)];

        return unique
            .map((transaction) => entries.get(transaction))
            .filter((entry): entry is LogTransaction => entry !== undefined);
    }

    /** Read the watermarks some transactions follow, each transaction's once while stored. */
    async after(transactions: readonly string[]): Promise<Watermark[]> {
        // collect each transaction's watermarks once
        const entries = await this.transactions(transactions);
        if (entries.length === 0) {
            return [];
        }
        if (entries.length === 1) {
            return [...nth(entries, 0).after];
        }
        const watermarks = entries.flatMap((entry) => entry.after);

        return [...new Map(watermarks.map((each) => [JSON.stringify(each), each])).values()];
    }

    /** Read the database as of a position, once for all its readers. */
    at(position: LogPosition): Snapshot {
        return this.#snapshots.take(position.sequence, position.epoch, () => {
            // read the changes since the position from memory, else from the log
            const logged = this.database.log.memoize();

            const images: Snapshot["images"] = async (table, after, upto) =>
                upto <= after || this.#sequence < upto || !this.#remembers(table, after)
                    ? await logged(table, after, upto)
                    : this.#recent(table, after, upto);

            return this.database.log.at(position, images, this.#rows);
        });
    }

    /** Weigh a read in characters: its key's and its rows' values', binary ones in bytes. */
    static #weigh(this: void, key: string, rows: readonly Row[]): number {
        // count the key, then each value
        let size = key.length;
        for (const value of rows.flatMap((row) => Object.values(row))) {
            // count binary by its bytes, text and exact integers by their characters
            if (value instanceof Uint8Array) {
                size += value.byteLength;
            } else if (typeof value === "string" || typeof value === "bigint") {
                size += String(value).length;
            }
            // count any other value as JSON
            else {
                size += JSON.stringify(value).length;
            }
        }

        return size;
    }

    /** Read a table's row images before their first change in memory between two sequences. */
    #recent(table: Table, after: number, upto: number): ReadonlyMap<string, Row | null> {
        // take each row's first change in the range
        const images = new Map<string, Row | null>();
        for (let index = this.#after(after); index < this.#changes.length; index += 1) {
            const change = nth(this.#changes, index);
            if (change.sequence > upto) {
                break;
            }
            const key = change.table === table ? Key.name(table, change.key) : undefined;
            if (key !== undefined && !images.has(key)) {
                images.set(key, Change.before(change));
            }
        }

        return images;
    }

    /** Share the evaluation of streams deciding alike at a position, returning the one to use. */
    join(stream: Stream, evaluation: Evaluation, position: LogPosition): Evaluation {
        // rekey a shared evaluation whose audience changed
        const key = evaluation.key;
        const share = this.#shares.get(evaluation);
        if (share !== undefined) {
            if (share.key !== key && !this.#evaluations.has(key)) {
                this.#evaluations.delete(share.key);
                this.#evaluations.set(key, evaluation);
                share.key = key;
            }

            return evaluation;
        }

        // join a shared evaluation at the same position, or share this one
        const shared = this.#evaluations.get(key);
        const current = shared?.position;
        if (shared !== undefined && current !== undefined && LogPosition.same(current, position)) {
            found(this.#shares, shared).streams.add(stream);
            evaluation.disarm();

            return shared;
        } else if (shared === undefined) {
            this.#evaluations.set(key, evaluation);
            this.#shares.set(evaluation, { key, streams: new Set([stream]) });
        }

        return evaluation;
    }

    /** Report whether several streams share an evaluation. */
    isShared(evaluation: Evaluation): boolean {
        return (this.#shares.get(evaluation)?.streams.size ?? 0) > 1;
    }

    /** Take a stream out of a shared evaluation, reporting whether others still share it. */
    leave(stream: Stream, evaluation: Evaluation): boolean {
        // skip an unshared evaluation
        const share = this.#shares.get(evaluation);
        if (share === undefined) {
            return false;
        }

        // forget and disarm the share after its last stream
        share.streams.delete(stream);
        if (share.streams.size === 0) {
            if (this.#evaluations.get(share.key) === evaluation) {
                this.#evaluations.delete(share.key);
            }
            this.#shares.delete(evaluation);
            evaluation.disarm();
        }

        return share.streams.size > 0;
    }

    /** Hand a recorded request's row now and after each change, until aborted. */
    async followRequest(
        key: RequestKey,
        apply: (row: SubscriptionRequest | undefined) => void,
        signal: AbortSignal,
    ): Promise<void> {
        // register before reading, so the watch hands every later change
        const name = Subscription.key(key);
        const followed = this.#requests.get(name) ?? { key, handlers: new Set() };
        this.#requests.set(name, followed);
        followed.handlers.add(apply);
        try {
            // read the row now, then hand changes until aborted, watching anew once a watch ends
            let watching = this.#watch();
            const [row] = await Subscription.requests(this.database, [key]);
            apply(row);
            for (;;) {
                await abortable(watching, signal);
                watching = this.#watch();
            }
        } finally {
            // stop the watch once its last follower leaves
            followed.handlers.delete(apply);
            if (followed.handlers.size === 0) {
                this.#requests.delete(name);
            }
            if (this.#requests.size === 0) {
                this.#requesting?.abort();
            }
        }
    }

    /** Start the request watch unless one runs, its failure reaching the followers racing it. */
    #watch(): Promise<void> {
        // mark a new watch's failure handled, as followers race the watch in turns
        if (this.#requested === undefined) {
            const { telemetry } = this.database.state.environment;
            const watching = Telemetry.detach(telemetry, () => this.#watchRequests());
            watching.catch(() => {});
            this.#requested = watching;
        }

        return this.#requested;
    }

    /** Hand each followed request's row after each commit to the subscription table. */
    async #watchRequests(): Promise<void> {
        // take over as the request watch
        const requesting = new AbortController();
        this.#requesting = requesting;
        const table = subscriptionTable[TABLE].sqlName;
        try {
            const watching = this.database.log.waitUntil(async (committed) => {
                // read every followed request at once and hand each row to its followers
                if (committed.has(table) && this.#requests.size > 0) {
                    const keys = [...this.#requests.values()].map((followed) => followed.key);
                    const rows = await Subscription.requests(this.database, keys);
                    const byKey = new Map(rows.map((row) => [Subscription.key(row), row]));
                    for (const [name, { handlers }] of this.#requests) {
                        for (const apply of handlers) {
                            apply(byKey.get(name));
                        }
                    }
                }

                return this.#requests.size === 0;
            }, requesting.signal);

            // end once stopped
            await watching.catch((error: unknown) => {
                if (error !== requesting.signal.reason) {
                    throw error;
                }
            });
        } finally {
            // forget this watch unless a later one replaced it
            if (this.#requesting === requesting) {
                this.#requested = undefined;
                this.#requesting = undefined;
            }
        }
    }

    /** Wait until the feed passes a sequence or a watched change past it, fails, or aborts. */
    async next(
        sequence: number,
        signal: AbortSignal | readonly AbortSignal[],
        watched?: {
            readonly watches: readonly Watch[];
            readonly scopes?: readonly string[];
            readonly routes?: readonly string[];
            /** The watch that decides once woken, which the feed settles after. */
            readonly watch?: object;
        },
    ): Promise<void> {
        // return immediately when already failed, aborted or passed, without allocating routes
        const signals = signal instanceof AbortSignal ? [signal] : signal;
        const isAborted = () => signals.some((each) => each.aborted);
        const isPassed = () =>
            watched === undefined
                ? this.#sequence > sequence
                : this.#matchesTable(watched.watches, sequence) ||
                  (watched.scopes !== undefined &&
                      watched.scopes.length > 0 &&
                      this.#isTouched(watched.scopes, sequence));
        if (this.#failure === undefined && !isAborted() && !isPassed()) {
            // register under the routes, or for every page without watches
            const routes =
                watched === undefined
                    ? undefined
                    : (watched.routes ?? Watch.routes(watched.watches, watched.scopes ?? []));
            await new Promise<void>((resolve) => {
                // wake once past or past a watched change, failed or aborted
                const wake = () => {
                    if (isPassed() || this.#failure !== undefined || isAborted()) {
                        if (watched?.watch !== undefined) {
                            this.#deciding.add(watched.watch);
                        }
                        this.#unregister(wake, routes);
                        for (const each of signals) {
                            each.removeEventListener("abort", wake);
                        }
                        resolve();
                    }
                };
                this.#register(wake, routes);
                for (const each of signals) {
                    each.addEventListener("abort", wake, { once: true });
                }

                // rest the watch, whose results are taken
                if (watched?.watch !== undefined) {
                    this.#deciding.delete(watched.watch);
                    this.#settle();
                }
                wake();
            });
        }

        // report the reading failure
        if (this.#failure !== undefined) {
            throw this.#failure;
        }
    }

    /** Register a waiter under some routes, or for every page. */
    #register(wake: () => void, routes: readonly string[] | undefined): void {
        if (routes === undefined) {
            this.#waiting.add(wake);
        } else {
            for (const route of routes) {
                const waiting = this.#routes.get(route) ?? new Set<() => void>();
                waiting.add(wake);
                this.#routes.set(route, waiting);
            }
        }
    }

    /** Take a waiter off its routes, or off every page. */
    #unregister(wake: () => void, routes: readonly string[] | undefined): void {
        if (routes === undefined) {
            this.#waiting.delete(wake);
        } else {
            for (const route of routes) {
                const waiting = this.#routes.get(route);
                waiting?.delete(wake);
                if (waiting?.size === 0) {
                    this.#routes.delete(route);
                }
            }
        }
    }

    /** Wait until the active reading establishes its starting sequence, or the signal aborts. */
    async ready(signal: AbortSignal): Promise<void> {
        while (this.#start === Number.POSITIVE_INFINITY && this.#ready !== undefined) {
            await abortable(this.#ready, signal);
        }
    }

    /** Decide whether memory has every change of a table after a sequence. */
    #remembers(table: Table, after: number): boolean {
        return this.#covers([{ table, scopes: "every" }], after);
    }

    /** Decide whether stored changes cover every watched table after a sequence. */
    #covers(watches: readonly Watch[], sequence: number): boolean {
        return (
            sequence >= this.#start &&
            watches.every(
                ({ table }) =>
                    this.#tables.includes(table) &&
                    sequence >= (this.#lateStarts.get(table[TABLE].sqlName) ?? 0),
            )
        );
    }

    /** Decide whether any watched table and scope changed past a sequence, without allocating. */
    #matchesTable(watches: readonly Watch[], sequence: number): boolean {
        // treat sequences before the buffered window as changed when newer changes exist
        if (sequence < this.#start && this.#sequence > sequence) {
            return true;
        }

        // check each watched table-scope entry directly against the nested table map
        for (const watch of watches) {
            const scopes = this.#touchedTables.get(watch.table[TABLE].sqlName);
            if (scopes === undefined) {
                continue;
            }

            // check the wildcard scope when watching every scope
            if (watch.scopes === "every") {
                if ((scopes.get(EVERY_SCOPE) ?? -1) > sequence) {
                    return true;
                }
            }
            // check each watched scope
            else {
                for (const scope of watch.scopes) {
                    if ((scopes.get(scope) ?? -1) > sequence) {
                        return true;
                    }
                }
            }
        }

        return false;
    }

    /** Decide whether some scopes changed past a sequence. */
    #isTouched(scopes: readonly string[], sequence: number): boolean {
        return (
            (sequence < this.#start && this.#sequence > sequence) ||
            scopes.some((scope) => (this.#touchedScopes.get(scope) ?? -1) > sequence)
        );
    }

    /** Find the index of the first stored change after a sequence. */
    #after(sequence: number): number {
        // search the stored changes in sequence order
        let low = 0;
        let high = this.#changes.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (nth(this.#changes, middle).sequence <= sequence) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        return low;
    }

    /** List the logged tables of some tables, refusing any the database marks unlogged. */
    static #loggedTables(database: DatabaseConnection, tables: readonly Table[]): Table[] {
        // reject any schema-logged table that the database marked unlogged
        const logged = tables.filter((table) => describeLog(table) !== undefined);
        const unlogged = logged.find((table) => database.state.unlogged.has(table[TABLE].sqlName));
        if (unlogged !== undefined) {
            throw new TypeError(`feed cannot follow unlogged table '${unlogged[TABLE].sqlName}'`);
        }

        return logged;
    }

    /** Count a subscriber, starting to read with the first. */
    #join(): void {
        this.#subscribers += 1;
        if (this.#reading === undefined) {
            this.#read();
        }
    }

    /** Start reading the tables' changes and beating, replacing a reading under way. */
    #read(added?: readonly Table[]): void {
        // replace the reading under way
        this.#reading?.abort();
        const reading = new AbortController();
        this.#reading = reading;
        this.#failure = undefined;
        let markReady: (() => void) | undefined;
        const ready = new Promise<void>((resolve) => {
            markReady = resolve;
        });
        this.#ready = ready;
        const release = () => {
            markReady?.();
            markReady = undefined;
            if (this.#ready === ready) {
                this.#ready = undefined;
            }
        };
        const fail = (error: unknown) => {
            // start over at the head once the log dropped the position
            release();
            const isCurrent = this.#reading === reading && error !== reading.signal.reason;
            if (isCurrent && Feed.isLost(error)) {
                this.#forget();
                this.#read();
            }
            // report any other failure to this reading's subscribers
            else if (isCurrent) {
                this.#failure =
                    error instanceof Error
                        ? error
                        : new TypeError("feed reading failed", { cause: error });
                this.#wake();
                this.#tell();
            }
        };
        this.#follow(reading.signal, added, release).then(release, fail);
        this.#beat(reading.signal).catch(fail);
    }

    /** Feed more logged tables, replacing those of the same names. */
    declare(tables: readonly Table[]): void {
        // add the logged tables not fed yet
        const added = Feed.#loggedTables(this.database, tables).filter(
            (table) => !this.#tables.includes(table),
        );
        if (added.length === 0) {
            return;
        }

        // replace the tables of the same names
        const names = new Set(added.map((table) => table[TABLE].sqlName));
        const others = this.#tables.filter((table) => !names.has(table[TABLE].sqlName));
        const isReplacing = others.length < this.#tables.length;
        this.#tables = [...others, ...added];

        // drop the evaluations over the replaced tables
        const replaced = [...this.#evaluations].filter(([, each]) => !this.reads(each));
        for (const [key] of replaced) {
            this.#evaluations.delete(key);
        }

        // end the streams over the replaced tables
        if (isReplacing) {
            const replacing = this.#replacing;
            this.#replacing = new AbortController();
            replacing.abort();
        }

        // read them from now on
        if (this.#reading !== undefined) {
            this.#read(added);
        }
    }

    /** Count a subscriber out, stopping to read after the last. */
    #leave(): void {
        this.#subscribers -= 1;
        if (this.#subscribers === 0) {
            this.#reading?.abort();
            this.#reading = undefined;
            this.#ready = undefined;
            this.#forget();
            for (const evaluation of this.#evaluations.values()) {
                evaluation.disarm();
            }
            this.#evaluations.clear();
            this.#tell();
        }
    }

    /** Forget the position and everything read so far. */
    #forget(): void {
        // forget the changes and the position
        this.#changes = [];
        this.#start = Number.POSITIVE_INFINITY;
        this.#lateStarts.clear();
        this.#sequence = -1;
        this.#settled = -1;
        this.#followed = undefined;

        // forget what the changes touched
        this.#touchedScopes.clear();
        this.#touchedTables.clear();

        // forget the rows read at earlier positions
        this.windows.clear();
        this.#snapshots.clear();
        this.#rows.clear();
        this.encodings.clear();
    }

    /** Report whether a read failed because the log dropped the position. */
    static isLost(error: unknown): boolean {
        return (
            DatabaseError.is(error) &&
            (error.reason === "CHANGES_NOT_FOUND" || error.reason === "EPOCH_CONFLICT")
        );
    }

    /** Read each commit's changes into memory until the signal aborts. */
    async #follow(
        signal: AbortSignal,
        added: readonly Table[] | undefined,
        onReady: () => void,
    ): Promise<void> {
        // start at the latest position, or resume from the followed sequence after declaring tables
        let after = this.#sequence;
        if (after < 0) {
            const { log, epoch, sequence: latest } = await this.database.log.position();
            if (signal.aborted) {
                return;
            }
            this.#start = latest;
            this.#sequence = latest;
            this.#followed = { log, epoch };
            this.#lateStarts.clear();
            after = latest;
            onReady();
            this.#wake();
            this.#settle();
        } else {
            if (after > this.#start) {
                for (const table of added ?? []) {
                    this.#lateStarts.set(table[TABLE].sqlName, after);
                }
            }
            onReady();
        }

        // store each page and drop the oldest changes beyond the limit
        for await (const page of this.database.log.follow({ tables: this.tables, after }, signal, {
            isAdvancing: true,
        })) {
            if (signal.aborted) {
                return;
            }
            this.#changes.push(...page.changes);
            this.#sequence = page.sequence;

            // route the changes and trim history past the memory bound
            const routed = this.#touch(page.changes);
            if (this.#changes.length > this.#memory) {
                // drop the oldest changes, and the routes no later wait can tell apart from the start
                const dropped = this.#changes.splice(0, this.#changes.length - this.#memory);
                this.#start = nth(dropped, -1).sequence;

                // forget the scopes, tables and late table starts before the new start
                for (const [scope, touched] of this.#touchedScopes) {
                    if (touched <= this.#start) {
                        this.#touchedScopes.delete(scope);
                    }
                }
                for (const [table, scopes] of this.#touchedTables) {
                    for (const [scope, touched] of scopes) {
                        if (touched <= this.#start) {
                            scopes.delete(scope);
                        }
                    }
                    if (scopes.size === 0) {
                        this.#touchedTables.delete(table);
                    }
                }
                for (const [table, tableStart] of this.#lateStarts) {
                    if (tableStart <= this.#start) {
                        this.#lateStarts.delete(table);
                    }
                }
            }
            this.#wake(routed);
            this.#settle();
        }
    }

    /** Record each change's table and scope as touched, answering the waiters on their routes. */
    #touch(changes: readonly Change[]): Set<() => void> {
        const routed = new Set<() => void>();
        for (const change of changes) {
            // record the touched scopes and table-scope entries without allocating route keys
            this.#touchedScopes.set(change.scope, change.sequence);
            this.#touchedScopes.set(EVERY_SCOPE, change.sequence);
            const tableName = change.table[TABLE].sqlName;
            let scopes = this.#touchedTables.get(tableName);
            if (scopes === undefined) {
                scopes = new Map<string, number>();
                this.#touchedTables.set(tableName, scopes);
            }
            scopes.set(change.scope, change.sequence);
            scopes.set(EVERY_SCOPE, change.sequence);

            // collect waiters only when routed subscribers exist
            if (this.#routes.size > 0) {
                this.#collectRoute(change.scope, routed);
                this.#collectRoute(EVERY_SCOPE, routed);
                this.#collectRoute(Watch.route(change.table, change.scope), routed);
                this.#collectRoute(Watch.route(change.table, EVERY_SCOPE), routed);
            }
        }

        return routed;
    }

    /** Add every waiter on one route to the set to wake. */
    #collectRoute(route: string, routed: Set<() => void>): void {
        const waiting = this.#routes.get(route);
        if (waiting === undefined) {
            return;
        }
        for (const wake of waiting) {
            routed.add(wake);
        }
    }

    /** Wake the subscribers waiting for every page and those a page's changes route to. */
    #wake(routed?: ReadonlySet<() => void>): void {
        if (routed !== undefined && this.#waiting.size === 0) {
            for (const wake of routed) {
                wake();
            }

            return;
        }
        const routes =
            routed ?? new Set([...this.#routes.values()].flatMap((waiting) => [...waiting]));
        for (const wake of [...this.#waiting, ...routes]) {
            wake();
        }
    }

    /** Encode a captured row as an inserting change. */
    static #captured(table: Table, row: Row): RowChange {
        return { table: table[TABLE].sqlName, operation: "insert", row: table[TABLE].encode(row) };
    }
}

/** How a subscriber follows a feed's queries. */
export interface FeedOptions {
    /** The audience the rows are decided for, everyone by default. */
    readonly audience?: Audience;
    /** The queries of the subscriber's replica, `null` when unknown. */
    readonly previous?: Readonly<Record<string, Query>> | null;
    /** The interval pages at the head merge within, in milliseconds. */
    readonly every?: number;
    /** The signal ending the stream after its next completed page. */
    readonly drain?: AbortSignal;
    /** The subscriber's request the stream follows at its source, none by default. */
    readonly request?: StreamRequest;
    /** The scopes whose commits the stream publishes its position past, beside its queries'. */
    readonly scopes?: readonly string[];
    /** The follower's queued mutation ids, checked against a snapshot's start position. */
    readonly pending?: readonly string[];
    /** Receive the stream once it starts, to reshape it. */
    readonly opened?: (stream: Stream) => void;
    /** Receive the stream once it ends, however it ends. */
    readonly closed?: (stream: Stream) => void;
}

/** The inspection of a feed. */
export interface FeedInspection {
    /** The sequence the feed read the log up to, below zero before reading. */
    readonly sequence: number;
    /** The stored recent changes. */
    readonly changes: number;
    /** The subscribers it serves. */
    readonly subscribers: number;
    /** The subscriber limit. */
    readonly limit: number;
    /** The most rows and groups one evaluation may know. */
    readonly capacity: number;
    /** The shared evaluations with their stream counts. */
    readonly evaluations: readonly {
        /** The streams sharing the evaluation. */
        readonly streams: number;
        /** The dataflow of each of the evaluation's queries. */
        readonly dataflows: readonly DataflowInspection[];
    }[];
}

/** One value at a time from a producer to a consumer, the producer waiting for each take. */
class Handoff<Value> {
    /** The value given and not yet taken, with the wake-up of its giver. */
    #given: { readonly value: Value; readonly taken: () => void } | undefined;
    /** The wake-up of a consumer waiting for a value. */
    #waiting: (() => void) | undefined;
    /** Whether the producer ended. */
    #isEnded: boolean;
    /** The producer's failure. */
    #failure: { readonly error: unknown } | undefined;

    /** Start empty. */
    constructor() {
        // start with empty state
        this.#isEnded = false;
    }

    /** Give a value, resolving once the consumer took it, refusing once the consumer stopped. */
    give(value: Value): Promise<void> {
        // refuse a value once the consumer stopped
        if (this.#isEnded) {
            return Promise.reject(
                SyncError.of("REPLICA_UNAVAILABLE", "capture is unavailable: its consumer stopped"),
            );
        }

        return new Promise((taken) => {
            this.#given = { value, taken };
            this.#wake();
        });
    }

    /** End the values. */
    end(): void {
        this.#isEnded = true;
        this.#given?.taken();
        this.#wake();
    }

    /** End the values with the producer's failure. */
    fail(error: unknown): void {
        this.#failure = { error };
        this.end();
    }

    /** Take the values in order until the producer ends, rethrowing its failure. */
    async *take(): AsyncGenerator<Value> {
        for (;;) {
            // wait for a value or the end
            if (this.#given === undefined && !this.#isEnded) {
                await new Promise<void>((wake) => {
                    this.#waiting = wake;
                });
            }

            // hand over the given value
            const given = this.#given;
            if (given !== undefined) {
                this.#given = undefined;
                given.taken();
                yield given.value;
            }
            // rethrow the producer's failure
            else if (this.#failure !== undefined) {
                throw this.#failure.error;
            }
            // stop at the end
            else {
                return;
            }
        }
    }

    /** Wake a waiting consumer. */
    #wake(): void {
        this.#waiting?.();
        this.#waiting = undefined;
    }
}

/** A request streams follow: its key and their handlers of its row. */
interface FollowedRequest {
    /** The request's key. */
    readonly key: RequestKey;
    /** The handlers of its row, one per following stream. */
    readonly handlers: Set<(row: SubscriptionRequest | undefined) => void>;
}

/** A materialized dataflow reads share, with its audience and until when its decisions stand. */
interface SharedDataflow {
    /** The dataflow, at its last read's position. */
    readonly dataflow: Dataflow;
    /** The audience deciding its rows. */
    readonly audience: Audience;
    /** The queries comparing columns to exact times. */
    readonly schedules: readonly QueryTime[];
    /** The time its audience's decisions or scheduled queries change, absent for never. */
    until: number | undefined;
    /** The sequence its rows or groups last changed at, its load's at first. */
    changed: number;
    /** The time of its last read. */
    readAt: number;
}
