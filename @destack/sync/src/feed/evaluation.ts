import { Telemetry } from "@destack/environment";
import { TelemetryScope } from "@destack/telemetry";
import {
    TABLE,
    DatabaseError,
    Condition,
    Key,
    type Row,
    type Table,
    Change,
    LogPosition,
} from "@destack/db";
import { nth, present } from "@destack/schema";
import type { Query } from "../query/query.ts";
import { Deadline, QueryTime } from "../query/time.ts";
import type { Node } from "../query/node.ts";
import type { Page } from "../query/page.ts";
import { Dataflow, type DataflowInspection } from "../dataflow/dataflow.ts";
import { Run } from "../dataflow/run.ts";
import { type Decision, Patch, ViewRecord } from "../dataflow/sink.ts";
import { type Audience, Invalidation, Watch } from "./audience.ts";
import type { Feed } from "./feed.ts";

/** The recent advances an evaluation stores for the streams that share it. */
const DECIDED_RECENT = 4;

/** One set of queries evaluated for one audience over a feed, each its own dataflow. */
export class Evaluation {
    /** The feed the evaluation reads. */
    readonly #feed: Feed;
    /** The evaluation's spans, on the feed's telemetry. */
    readonly #scope: TelemetryScope;
    /** Who the evaluation serves. */
    readonly #audience: Audience;
    /** The images of the rows the subscriber holds, by which pages leave out unchanged rows. */
    readonly #record = new ViewRecord();
    /** The recent advances in the order decided, each a stream takes once. */
    #advances: {
        readonly index: number;
        readonly from: number;
        readonly advance: Promise<Advance>;
    }[];
    /** The last advance that went no further, while it stands: its order, sequence and expiry. */
    #idle: Pick<Advance, "index" | "from" | "access" | "until"> | undefined;
    /** The order of the last advance decided. */
    #index = 0;
    /** The queries, by name. */
    #queries: Readonly<Record<string, Query>>;
    /** Each query's dataflow, by name. */
    readonly #dataflows: Map<string, Dataflow>;
    /** Queries comparing columns to exact times, by name. */
    readonly #schedules: Map<string, QueryTime>;
    /** Cached name of the queries and the audience, cleared on reshape. */
    #key: string | undefined;
    /** The rows any query's dataflow has, which the subscriber has, by key. */
    readonly #present: Set<string>;
    /** The current log position, absent before the first hydration. */
    #position: LogPosition | undefined;
    /** The dataflows with the subscriber's rows at the position. */
    readonly #collected: Set<Dataflow>;
    /** The position an advance starts from while it is decided, absent between advances. */
    #from: LogPosition | undefined;
    /** The shared deadline timer for waiting streams, absent while none waits. */
    #deadline: Deadline | undefined;
    /** The shared feed wait at a sequence, absent while no stream waits. */
    #waiting:
        | {
              readonly sequence: number;
              readonly promise: Promise<void>;
              readonly abort: AbortController;
              count: number;
          }
        | undefined;
    /** Cached rowwise check across every dataflow, cleared on reshape. */
    #isRowwise: boolean | undefined;
    /** Cached watches across every dataflow, cleared on reshape. */
    #watches: Watch[] | undefined;
    /** Cached wake routes for the watches, cleared on reshape. */
    #routes: string[] | undefined;

    /** Compile queries for an audience over a feed. */
    constructor(feed: Feed, queries: Readonly<Record<string, Query>>, audience: Audience) {
        // start with empty state
        this.#advances = [];
        this.#idle = undefined;
        this.#from = undefined;
        this.#collected = new Set<Dataflow>();
        this.#schedules = new Map<string, QueryTime>();
        this.#key = undefined;
        this.#isRowwise = undefined;
        this.#watches = undefined;
        this.#routes = undefined;
        this.#present = new Set<string>();

        // compile each query
        this.#feed = feed;
        this.#scope = TelemetryScope.of(
            import.meta.destack.package,
            feed.database.state.environment.telemetry,
        );
        this.#audience = audience.copy?.() ?? audience;
        this.#queries = queries;
        this.#dataflows = new Map(
            Object.entries(queries).map(([name, query]) => [name, this.#compile(name, query)]),
        );
    }

    /** The name of the queries and the audience. */
    get key(): string {
        this.#key ??=
            this.#schedules.size === 0
                ? [...this.#dataflows.values()].map((dataflow) => dataflow.key).join("\n")
                : `${Dataflow.describe(this.#queries)}\n${this.#audience.key}`;

        return this.#key;
    }

    /** Compile one query over the feed's tables, refusing a table the feed does not read. */
    #compile(name: string, query: Query): Dataflow {
        // bind exact times
        const feed = this.#feed;
        const schedule = QueryTime.of(query, feed.clock.now());
        const compiled = schedule === undefined ? query : schedule.bound;
        if (schedule !== undefined) {
            this.#schedules.set(name, schedule);
        }

        // compile the query
        const dataflow = new Dataflow(
            { [name]: compiled },
            {
                audience: this.#audience,
                database: feed.database,
                ...(feed.upstream === undefined ? {} : { upstream: feed.upstream }),
                changesThrough: (watches, after, through, reader) =>
                    feed.changesThrough(watches, after, through, reader),
                capacity: feed.capacity,
                pageSize: feed.pageSize,
            },
        );

        // require the feed's tables
        for (const node of dataflow.nodes) {
            if (!feed.tables.includes(node.table)) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `table '${node.table[TABLE].name}' is invalid: not read by the feed`,
                );
            }
        }

        return dataflow;
    }

    /** Describe each query's dataflow. */
    inspect(): DataflowInspection[] {
        return [...this.#dataflows.values()].map((dataflow) => dataflow.inspect());
    }

    /** The log position its rows are complete at, absent before the first or after a failure. */
    get position(): LogPosition | undefined {
        return this.#from ?? this.#position;
    }

    /** Every node of the queries. */
    get nodes(): Node[] {
        return [...this.#dataflows.values()].flatMap((dataflow) => [...dataflow.nodes]);
    }

    /** The names of the tables the queries read. */
    get tables(): string[] {
        return [...new Set(this.nodes.map((node) => node.table[TABLE].sqlName))];
    }

    /** List the tables and scopes the queries and the audience read. */
    watches(): Watch[] {
        this.#watches ??= [...this.#dataflows.values()].flatMap((dataflow) => dataflow.watches());

        return this.#watches;
    }

    /** List the wake routes for this evaluation's watches. */
    #wakeRoutes(): readonly string[] {
        this.#routes ??= Watch.routes(this.watches(), []);

        return this.#routes;
    }

    /** List the rows the subscriber has, each key with its table. */
    rows(): Map<string, Table> {
        return new Map(
            [...this.#dataflows.values()].flatMap((dataflow) => [...dataflow.sink.rows()]),
        );
    }

    /** Take the advance after a stream's last one from its position, absent elsewhere. */
    async next(index: number, position: LogPosition): Promise<Advance | undefined> {
        // take the first advance from the position the stream has not taken
        const sequence = position.sequence;
        const known = this.#advances.find((each) => each.index > index && each.from === sequence);
        if (known !== undefined) {
            return await known.advance;
        }

        // decide only at the evaluation's own position
        if (this.position === undefined || !LogPosition.same(this.position, position)) {
            return undefined;
        }

        // answer nothing while the stream's last advance stands
        const idle = this.#idle;
        const now = this.#feed.clock.now();
        if (
            idle?.index === index &&
            idle.from === sequence &&
            this.#feed.sequence <= sequence &&
            (idle.until === undefined || idle.until > now)
        ) {
            const { access, until } = idle;

            return { index, from: sequence, pages: [], commits: [], sequence, access, until };
        }

        return await this.#decide(position);
    }

    /** Decide the next advance from a position, keeping a few recent ones for sharing streams. */
    #decide(position: LogPosition): Promise<Advance> {
        // decide the pages in order, one advance at a time
        this.#from = position;
        this.#index += 1;
        const decided = {
            index: this.#index,
            from: position.sequence,
            advance: this.#pagesAfter(position, this.#index),
        };
        this.#advances = [...this.#advances, decided].slice(-DECIDED_RECENT);
        this.#idle = undefined;

        // note the last advance once it went no further, and forget a failed one
        decided.advance.then(
            (advance) => {
                this.#from = undefined;
                if (advance.sequence === advance.from && this.#advances.at(-1) === decided) {
                    this.#idle = advance;
                }
            },
            () => {
                this.#from = undefined;
                this.#position = undefined;
                this.#advances = this.#advances.filter((each) => each !== decided);
            },
        );

        return decided.advance;
    }

    /** Wait until the feed passes a change in some scopes, the decisions expire, or aborts. */
    async wait(
        sequence: number,
        signal: AbortSignal | readonly AbortSignal[],
        scopes: readonly string[],
    ): Promise<void> {
        // wait on the next deadline
        const until = await this.#until();
        const base = signal instanceof AbortSignal ? [signal] : signal;
        let signals: readonly AbortSignal[] = base;
        if (until !== undefined) {
            // wake the waiters of an earlier deadline, and arm one timer for this one
            if (this.#deadline?.until !== until) {
                this.#deadline?.cancel();
                this.#deadline = new Deadline(this.#feed.clock, until);
            }
            signals = [...base, this.#deadline.signal];
        }

        // wait directly on the feed when extra scopes are watched
        if (scopes.length > 0) {
            return this.#feed.next(sequence, signals, { watches: this.watches(), scopes });
        }

        // share one feed wait across every stream waiting at the same sequence
        if (signals.some((each) => each.aborted)) {
            return;
        }
        const entry = this.#sharedWait(sequence);
        if (entry === undefined) {
            return this.#feed.next(sequence, signals, {
                watches: this.watches(),
                routes: this.#wakeRoutes(),
            });
        }
        entry.count += 1;
        try {
            await new Promise<void>((resolve, reject) => {
                // resolve on feed wakeup or abort, and reject on feed failure
                const detach = () => {
                    for (const each of signals) {
                        each.removeEventListener("abort", onAbort);
                    }
                };
                const done = () => {
                    detach();
                    resolve();
                };
                const fail = (error: unknown) => {
                    detach();
                    reject(error);
                };
                const onAbort = () => {
                    detach();
                    resolve();
                };
                for (const each of signals) {
                    each.addEventListener("abort", onAbort, { once: true });
                }
                entry.promise.then(done, fail);
            });
        } finally {
            entry.count -= 1;
            if (entry.count === 0) {
                if (this.#waiting === entry) {
                    this.#waiting = undefined;
                }
                entry.abort.abort();
            }
        }
    }

    /** Reuse or start the shared feed wait at a sequence, absent for a lagging sequence. */
    #sharedWait(sequence: number):
        | {
              readonly sequence: number;
              readonly promise: Promise<void>;
              readonly abort: AbortController;
              count: number;
          }
        | undefined {
        // reuse the active wait at this sequence, or let lagging waiters wait directly
        if (this.#waiting !== undefined) {
            if (this.#waiting.sequence === sequence) {
                return this.#waiting;
            }
            if (this.#waiting.sequence > sequence) {
                return undefined;
            }
        }

        // start one feed wait for this sequence
        const abort = new AbortController();
        const promise = this.#feed.next(sequence, abort.signal, {
            watches: this.watches(),
            routes: this.#wakeRoutes(),
        });
        const entry = { sequence, promise, abort, count: 0 };
        this.#waiting = entry;
        // clear the shared wait once settled
        const clear = () => {
            if (this.#waiting === entry) {
                this.#waiting = undefined;
            }
        };
        void promise.then(clear, clear);

        return entry;
    }

    /** Disarm the deadline timer and shared wait once no stream uses this evaluation. */
    disarm(): void {
        // stop both timers and waits owned by this evaluation
        this.#deadline?.stop();
        this.#deadline = undefined;
        this.#waiting?.abort.abort();
        this.#waiting = undefined;
    }

    /** Move to other queries at the current position, sending the difference. */
    async reshape(queries: Readonly<Record<string, Query>>): Promise<Page> {
        // compare the queries
        const position = this.#requirePosition();
        const difference = QueryDifference.of(this.#queries, queries);

        // remove old schedules before compiling
        const kept = new Map<string, Dataflow>();
        for (const name of Object.keys(difference.kept)) {
            kept.set(name, present(this.#dataflows.get(name), `dataflow for '${name}'`));
        }
        const removed = difference.removed.map(
            (name) => [name, present(this.#dataflows.get(name), `dataflow for '${name}'`)] as const,
        );
        for (const [name] of removed) {
            this.#schedules.delete(name);
        }
        const added = new Map<string, Dataflow>();
        for (const [name, query] of Object.entries(difference.added)) {
            added.set(name, this.#compile(name, query));
        }

        // clear cached query metadata
        this.#queries = queries;
        this.#advances = [];
        this.#idle = undefined;
        this.#key = undefined;
        this.#isRowwise = undefined;
        this.#watches = undefined;
        this.#routes = undefined;

        return await this.#replace(kept, added, removed, position, false);
    }

    /** Replace dataflows at a position, marking the page complete once the subscriber caught up. */
    async #replace(
        kept: ReadonlyMap<string, Dataflow>,
        added: ReadonlyMap<string, Dataflow>,
        removed: readonly (readonly [string, Dataflow])[],
        position: LogPosition,
        isComplete: boolean,
    ): Promise<Page> {
        // collect the queries over the removed queries' tables
        await this.#collectOver(
            new Set(removed.flatMap(([, { nodes }]) => nodes.map(({ table }) => table))),
            position,
        );

        // select the added queries' rows at the position
        const patches = await this.#select([...added.values()], position);

        // replace the removed dataflows
        const dropped = new Patch();
        for (const [, dataflow] of removed) {
            this.#collected.delete(dataflow);
            for (const [key, table] of dataflow.sink.rows()) {
                dropped.rows.set(key, { table, row: Key.parse(table, key), operation: "delete" });
            }
            for (const { node, group } of dataflow.sink.groups()) {
                dropped.result(node, group, undefined);
            }
        }
        this.#dataflows.clear();
        for (const [name, dataflow] of [...kept, ...added]) {
            this.#dataflows.set(name, dataflow);
        }

        // send what entered and left the union at the position
        const patch = this.#union([dropped, ...patches], false);

        return await patch.page(position, this.#audience, this.#feed, this.#record, {
            reset: false,
            complete: isComplete,
        });
    }

    /** Digest the access that decided the rows at the position. */
    async access(): Promise<string | undefined> {
        return await this.#audience.digest?.();
    }

    /** Decide the subscriber's rows again after some changes, sending the difference. */
    async redecide(
        previous: LogPosition,
        position: LogPosition,
        isComplete: boolean,
        changes: readonly Change[],
    ): Promise<Page> {
        // collect the subscriber's rows before the changes
        if (this.#collected.size < this.#dataflows.size) {
            await this.collect(previous);
        }
        const before = this.rows();
        await this.#refreshAudience(position);
        const after = await this.collect(position);

        // send the difference
        const patch = this.#difference(before, after, this.nodes, changes);

        return await patch.page(position, this.#audience, this.#feed, this.#record, {
            reset: false,
            complete: isComplete,
        });
    }

    /** Send the pages of the changes after a position, spanning only watched changes. */
    advance(
        after: LogPosition,
        isComplete: boolean,
        signal: AbortSignal,
        commits?: CommitRequest[],
    ): Promise<AsyncGenerator<Page, number>> {
        // skip the span for commits the queries do not watch
        const watches = this.watches();
        if (!this.#feed.isChanged(watches, after.sequence)) {
            return Promise.resolve(this.#advance(after, isComplete, signal, watches, commits));
        }

        return this.#turn("destack.evaluation.advance", {}, () =>
            this.#advance(after, isComplete, signal, watches, commits),
        );
    }

    /** Send the pages of the changes after a position, returning the sequence read up to. */
    async *#advance(
        after: LogPosition,
        isComplete: boolean,
        signal: AbortSignal,
        watches: readonly Watch[],
        commits?: CommitRequest[],
    ): AsyncGenerator<Page, number> {
        // read from the feed or the log
        const { sequence } = after;
        const read = await this.#feed.changes(watches, sequence);
        if (read === undefined) {
            throw DatabaseError.of(
                "CHANGES_NOT_FOUND",
                `changes after ${sequence} in the log not found`,
            );
        }

        // step each run of whole transactions, over the tables the queries read
        let from = sequence;
        const runs = Evaluation.#chunks(read.changes, this.#feed.pageSize);
        for (const [index, changes] of runs.entries()) {
            if (signal.aborted) {
                break;
            }

            // show the last run at the read's end, yielding between chunks of a multi-chunk run
            const last = nth(changes, -1).sequence;
            const isLast = index === runs.length - 1;
            const position = { ...after, sequence: isLast ? Math.max(last, read.sequence) : last };
            if (index > 0) {
                await this.#feed.scheduler.yield();
            }

            // read the watermarks and recorded requests the run carries
            const transactions = changes.flatMap((change) => change.transaction ?? []);
            const entries = await this.#feed.transactions(transactions);
            const written =
                entries.length === 0
                    ? []
                    : entries.length === 1
                      ? [...nth(entries, 0).after]
                      : [
                            ...new Map(
                                entries
                                    .flatMap((entry) => entry.after)
                                    .map((each) => [JSON.stringify(each), each]),
                            ).values(),
                        ];
            if (commits !== undefined) {
                for (const entry of entries) {
                    if (entry.caller !== null && entry.request !== null) {
                        commits.push({ caller: entry.caller, request: entry.request });
                    }
                }
            }
            const dependent = (page: Page): Page =>
                written.length === 0 ? page : { ...page, after: written };

            // read what the run's changes invalidate, from the run's start
            const previous = { ...after, sequence: from };
            const before = await this.access();
            let patch: Patch | undefined;

            // decide every row again on a changed access or decision
            const { access, all, rows } = await this.#audience.invalidates(changes);
            const isDecidedAnew = access.length > 0 || all.length > 0;
            if (isDecidedAnew) {
                const deciding = [...access, ...all];
                const attributes = {
                    "destack.evaluation.reason": "all",
                    "destack.evaluation.changed": [
                        ...new Set(deciding.map((each) => each.table[TABLE].sqlName)),
                    ],
                };
                const page = await this.#scope.span("destack.evaluation.redecide", attributes, () =>
                    this.redecide(previous, position, isComplete, changes),
                );
                yield dependent(page);
            }
            // decide the changed rows and the rows they invalidate by their images
            else if (this.isRowwise) {
                this.#collected.clear();
                patch = await this.#decideImages(previous, position, changes, rows);
            }
            // step each query over its changes, deciding one again that reads an invalidated table
            else {
                const snapshots = [previous, position].map((each) => this.#feed.at(each));
                patch = await this.#step(previous, position, changes, await rows?.(snapshots));
            }

            // send what changed, and a changed access without rows too, as the position moves under it
            const isMoved = (await this.access()) !== before;
            if (patch !== undefined && (patch.size > 0 || isMoved)) {
                yield dependent(
                    await patch.page(position, this.#audience, this.#feed, this.#record, {
                        reset: false,
                        complete: isComplete,
                    }),
                );
            }
            from = position.sequence;
        }

        // take the later position of the steps and the read
        const latest = Math.max(sequence, read.sequence);
        const advanced = signal.aborted ? from : latest;
        this.#move({ ...after, sequence: advanced });

        return advanced;
    }

    /** Hydrate all queries, or some by name, at a position. */
    hydrate(position: LogPosition, names?: readonly string[]): Promise<AsyncGenerator<Page, Page>> {
        return this.#turn("destack.evaluation.hydrate", {}, () => this.#hydrate(position, names));
    }

    /** Run one turn of the evaluation in a span of its own, linked to the span asking for it. */
    #turn<Pages extends AsyncGenerator<Page, unknown>>(
        name: string,
        attributes: Readonly<Record<string, string>>,
        pages: () => Pages,
    ): Promise<Pages> {
        const { telemetry } = this.#feed.database.state.environment;

        // name the queries and the tables they read, so a turn's statements are attributable
        const named = {
            ...attributes,
            "destack.evaluation.queries": [...this.#dataflows.keys()],
            "destack.evaluation.tables": this.tables,
        };

        return Telemetry.detach(telemetry, (links) =>
            this.#scope.span(name, named, async () => pages(), { links }),
        );
    }

    /** Hydrate all queries from a reset, or add some by name. */
    async *#hydrate(position: LogPosition, names?: readonly string[]): AsyncGenerator<Page, Page> {
        // send each full page
        const isFull = names === undefined;
        let isFirst = isFull;
        const selected = isFull
            ? [...this.#dataflows.values()]
            : names.map((name) => present(this.#dataflows.get(name), `dataflow for '${name}'`));
        const pending: Patch[] = [];
        const base = this.#run(position);
        for (const dataflow of selected) {
            const run = base.with();
            pending.push(run.patch);

            // select the query's rows and results
            const batches = await dataflow.hydrate(run);
            while ((await batches.next()).done !== true) {
                await this.#feed.scheduler.yield();
                if (run.patch.size >= this.#feed.pageSize) {
                    const patch = this.#union(pending.splice(0), false);
                    yield await patch.page(position, this.#audience, this.#feed, this.#record, {
                        reset: isFirst,
                        complete: false,
                    });
                    isFirst = false;
                    run.patch.drain();
                    pending.push(run.patch);
                }
            }
            this.#collected.add(dataflow);
        }
        this.#position = position;

        // send what remains as the last page, then take the rows the queries have as the subscriber's
        const patch = this.#union(pending, false);
        this.#rememberRows();

        return await patch.page(position, this.#audience, this.#feed, this.#record, {
            reset: isFirst,
            complete: false,
        });
    }

    /** Collect every row and result as of a position. */
    async collect(position: LogPosition): Promise<Patch> {
        // select every query's rows as of the position
        this.forget(position);
        const patches = await this.#select([...this.#dataflows.values()], position);
        const patch = this.#union(patches, false);
        this.#rememberRows();

        return patch;
    }

    /** Collect the remaining queries over some tables. */
    async #collectOver(tables: ReadonlySet<Table>, position: LogPosition): Promise<void> {
        // select the rows of the remaining queries
        const dataflows = [...this.#dataflows.values()].filter(
            (dataflow) =>
                !this.#collected.has(dataflow) &&
                dataflow.nodes.some(({ table }) => tables.has(table)),
        );
        await this.#select(dataflows, position);

        // add the rows to the subscriber's
        for (const key of dataflows.flatMap((dataflow) => [...dataflow.sink.rows().keys()])) {
            this.#present.add(key);
        }
    }

    /** Select the rows of some queries at a position. */
    async #select(dataflows: readonly Dataflow[], position: LogPosition): Promise<Patch[]> {
        // hydrate each query
        const patches: Patch[] = [];
        const base = this.#run(position);
        for (const dataflow of dataflows) {
            dataflow.forget(position);
            const run = base.with();
            const batches = await dataflow.hydrate(run);
            while ((await batches.next()).done !== true) {
                await this.#feed.scheduler.yield();
            }
            this.#collected.add(dataflow);
            patches.push(run.patch);
        }

        return patches;
    }

    /** Take every row a query's dataflow has as one the subscriber has. */
    #rememberRows(): void {
        this.#present.clear();
        for (const key of this.rows().keys()) {
            this.#present.add(key);
        }
    }

    /** Forget everything and select nothing as of a position. */
    forget(position: LogPosition): void {
        // empty each dataflow at the position
        for (const dataflow of this.#dataflows.values()) {
            dataflow.forget(position);
        }
        this.#present.clear();
        this.#position = position;
        this.#collected.clear();
    }

    /** Whether every query decides each row by itself, holding no rows between changes. */
    get isRowwise(): boolean {
        this.#isRowwise ??= [...this.#dataflows.values()].every((dataflow) => dataflow.isRowwise);

        return this.#isRowwise;
    }

    /** Step each query over its changes, deciding one again that reads an invalidated table. */
    async #step(
        previous: LogPosition,
        position: LogPosition,
        changes: readonly Change[],
        invalidated: ReadonlyMap<Table, Condition> | undefined,
    ): Promise<Patch> {
        // find the queries to decide again
        const dataflows = [...this.#dataflows.values()];
        const redecided = new Set(
            dataflows.filter((dataflow) =>
                dataflow.reads().some((watch) => invalidated?.has(watch.table) === true),
            ),
        );

        // collect the queries over the changed tables
        const altered = dataflows.filter(
            (dataflow) =>
                redecided.has(dataflow) ||
                changes.some((change) => Watch.matches(dataflow.reads(), change)),
        );
        await this.#collectOver(
            new Set(altered.flatMap(({ nodes }) => nodes.map(({ table }) => table))),
            previous,
        );

        // decide by the access after the changes
        if (invalidated !== undefined) {
            await this.#refreshAudience(position);
        }

        // move each query to the position
        const patches: Patch[] = [];
        const base = this.#run(position);
        for (const dataflow of dataflows) {
            const reads = dataflow.reads();
            const relevant = changes.filter((change) => Watch.matches(reads, change));
            // decide every row of the query again
            if (redecided.has(dataflow)) {
                patches.push(await this.#redecideDataflow(dataflow, position, changes));
                await this.#feed.scheduler.yield();
            }
            // move past changes the query does not read
            else if (relevant.length === 0) {
                dataflow.move(position);
            }
            // step the matching changes
            else {
                const run = base.with(relevant);
                await dataflow.step(run);
                patches.push(run.patch);
                await this.#feed.scheduler.yield();
            }
        }

        // invalidate due times on changed tables
        if (this.#schedules.size > 0 && changes.length > 0) {
            const changedTables = new Set(changes.map((change) => change.table));
            for (const schedule of this.#schedules.values()) {
                schedule.invalidate(changedTables);
            }
        }

        return this.#union(patches, true);
    }

    /** Decide every row of one query again, returning the difference. */
    #redecideDataflow(
        dataflow: Dataflow,
        position: LogPosition,
        changes: readonly Change[],
    ): Promise<Patch> {
        const attributes = {
            "destack.evaluation.reason": "rows",
            "destack.evaluation.changed": [
                ...new Set(changes.map((each) => each.table[TABLE].sqlName)),
            ],
        };

        return this.#scope.span("destack.evaluation.redecide", attributes, async () => {
            // select the rows at the position
            const before = new Map(dataflow.sink.rows());
            dataflow.forget(position);
            const run = this.#run(position).with();
            const batches = await dataflow.hydrate(run);
            while ((await batches.next()).done !== true) {
                await this.#feed.scheduler.yield();
            }

            return this.#difference(before, run.patch, dataflow.nodes, changes);
        });
    }

    /** Compare rows, sending a changed row and a row with concealable columns again. */
    #difference(
        before: Parameters<typeof Patch.difference>[0],
        after: Patch,
        nodes: Parameters<typeof Patch.difference>[2],
        changes: readonly Change[],
    ): Patch {
        const changed = new Set(
            changes.map((change) => Key.name(change.table, Change.image(change))),
        );

        return Patch.difference(
            before,
            after,
            nodes,
            (table, key) => changed.has(key) || this.#audience.concealable(table).length > 0,
        );
    }

    /** Decide each changed or affected row by its first and last image. */
    async #decideImages(
        previous: LogPosition,
        position: LogPosition,
        changes: readonly Change[],
        rows: Invalidation["rows"],
    ): Promise<Patch> {
        // take each queried row's first and last image
        const readTables = new Set(
            [...this.#dataflows.values()].flatMap((dataflow) =>
                dataflow.reads().map((watch) => watch.table),
            ),
        );
        const images = new Map<string, Image>();
        for (const change of changes) {
            if (!readTables.has(change.table)) {
                continue;
            }
            const key = Key.name(change.table, change.key);
            const known = images.get(key);
            images.set(key, {
                table: change.table,
                before: known === undefined ? Change.before(change) : known.before,
                after: Change.after(change),
            });
        }

        // add the rows the changes invalidate, as they stand before the changes and after them
        const changed = new Set(images.keys());
        const snapshots = [previous, position].map((each) => this.#feed.at(each));
        const invalidated =
            rows === undefined ? new Map<Table, Condition>() : await rows(snapshots);
        for (const [table, where] of invalidated) {
            if (!readTables.has(table)) {
                continue;
            }
            const [before, after] = await Promise.all([
                this.#run(previous).matching(table, where),
                this.#run(position).matching(table, where),
            ]);
            for (const [side, matched] of [
                ["before", before],
                ["after", after],
            ] as const) {
                for (const row of matched) {
                    const key = Key.name(table, row);
                    if (!changed.has(key)) {
                        const image = images.get(key) ?? { table, before: null, after: null };
                        images.set(key, { ...image, [side]: row });
                    }
                }
            }
        }

        // decide the images before the changes, then refresh the access and decide them after
        const was = await this.#selected(previous, images, "before");
        if (rows !== undefined) {
            await this.#refreshAudience(position);
        }
        const is = await this.#selected(position, images, "after");

        // send the rows entering and leaving, and the changed rows staying
        const patch = new Patch();
        for (const [key, { table, after }] of images) {
            if (after !== null && is.has(key) && !was.has(key)) {
                patch.rows.set(key, { table, row: after, operation: "insert" });
            } else if (after !== null && is.has(key) && changed.has(key)) {
                patch.rows.set(key, { table, row: after, operation: "update" });
            } else if (was.has(key) && !is.has(key)) {
                patch.rows.set(key, { table, row: Key.parse(table, key), operation: "delete" });
            }
        }

        return patch;
    }

    /** List the keys of the images on one side the queries have at a position. */
    async #selected(
        position: LogPosition,
        images: ReadonlyMap<string, Image>,
        side: "before" | "after",
    ): Promise<Set<string>> {
        // group the side's images by table
        const tables = new Map<Table, Map<Row, string>>();
        for (const [key, image] of images) {
            const row = image[side];
            if (row !== null) {
                const rows = tables.get(image.table) ?? new Map<Row, string>();
                tables.set(image.table, rows.set(row, key));
            }
        }

        // keep each row a query has, deciding its visibility as of the position
        const run = this.#run(position);
        const selected = new Set<string>();
        for (const [table, rows] of tables) {
            for (const dataflow of this.#dataflows.values()) {
                for (const row of await dataflow.select(table, [...rows.keys()], run)) {
                    selected.add(present(rows.get(row), "a selected row's key"));
                }
            }
        }

        return selected;
    }

    /** Join the queries' decisions into the subscriber's rows. */
    #union(patches: readonly Patch[], isStep: boolean): Patch {
        // take every group as decided, keeping a leaving group another query still shows
        const union = new Patch();
        const dataflows = [...this.#dataflows.values()];
        for (const patch of patches) {
            for (const [key, result] of patch.results) {
                const isLeaving = result.group !== null && result.values === null;
                const isShown = dataflows.some((dataflow) => dataflow.sink.shows(key));
                if (!isLeaving || !isShown) {
                    union.results.set(key, result);
                }
            }
        }

        // take each row's latest present image, or its key once a query let it go
        const decided = new Map<string, Decision>();
        for (const patch of patches) {
            for (const [key, decision] of patch.rows) {
                const known = decided.get(key);
                if (known === undefined || decision.operation !== "delete") {
                    decided.set(key, decision);
                }
            }
        }

        // send a row entering the union, changing in it or leaving it
        for (const [key, decision] of decided) {
            const isBefore = this.#present.has(key);
            const isAfter = dataflows.some((dataflow) => dataflow.sink.has(key));
            if (isAfter && !isBefore) {
                this.#present.add(key);
                union.rows.set(key, { ...decision, operation: "insert" });
            } else if (isAfter && decision.operation !== "delete" && isStep) {
                union.rows.set(key, { ...decision, operation: "update" });
            } else if (!isAfter && isBefore) {
                this.#present.delete(key);
                union.rows.set(key, {
                    table: decision.table,
                    row: Key.parse(decision.table, key),
                    operation: "delete",
                });
            }
        }

        return union;
    }

    /** Decide by the access at a position, dropping cached watches and wake routes. */
    async #refreshAudience(position: LogPosition): Promise<void> {
        await this.#audience.refresh(position);
        this.#watches = undefined;
        this.#routes = undefined;
    }

    /** Move every query's dataflow to a later position of the same epoch. */
    #move(position: LogPosition): void {
        for (const dataflow of this.#dataflows.values()) {
            dataflow.advance(position);
        }
        this.#position = position;
    }

    /** Read the current position, refusing an evaluation that never hydrated. */
    #requirePosition(): LogPosition {
        const position = this.#position;
        if (position === undefined) {
            throw new TypeError("an evaluation moves only once it hydrated");
        }

        return position;
    }

    /** Decide the pages after the current position, and a refresh once decisions expire. */
    async #pagesAfter(position: LogPosition, index: number): Promise<Advance> {
        // decide what follows
        const pages: Page[] = [];
        const commits: CommitRequest[] = [];
        const advancing = await this.advance(position, true, new AbortController().signal, commits);
        let next = await advancing.next();
        while (next.done !== true) {
            pages.push(next.value);
            next = await advancing.next();
        }

        // refresh expired decisions and due queries
        const sequence = next.value;
        const now = this.#feed.clock.now();
        let audienceUntil = await this.#audience.until();
        if (audienceUntil !== undefined && audienceUntil <= now) {
            const at = { ...position, sequence };
            pages.push(await this.redecide(at, at, true, []));
            audienceUntil = await this.#audience.until();
        }
        const duePage = await this.#rebindDue({ ...position, sequence }, now);
        if (duePage !== undefined) {
            pages.push(duePage);
        }
        const until = await this.#until(audienceUntil);

        // move the last page to the sequence the pages arrive at, past commits outside the queries
        const last = pages.at(-1);
        if (last !== undefined && last.position.sequence < sequence) {
            pages[pages.length - 1] = { ...last, position: { ...last.position, sequence } };
        }

        return {
            index,
            from: position.sequence,
            pages,
            commits,
            sequence,
            access: await this.access(),
            until,
        };
    }

    /** Read the earliest deadline across the audience and any scheduled queries. */
    async #until(audienceUntil?: number): Promise<number | undefined> {
        const floor = audienceUntil ?? (await this.#audience.until());
        if (this.#schedules.size === 0) {
            return floor;
        }

        return await QueryTime.earliest(this.#feed.database, this.#schedules.values(), floor);
    }

    /** Re-bind only the scheduled queries whose due instant has arrived, returning their diff. */
    async #rebindDue(position: LogPosition, now: number): Promise<Page | undefined> {
        // find queries whose due time arrived
        if (this.#schedules.size === 0) {
            return undefined;
        }
        const due = new Set<string>();
        for (const [name, schedule] of this.#schedules) {
            const next = await schedule.due(this.#feed.database);
            if (next !== undefined && next <= now) {
                due.add(name);
            }
        }
        if (due.size === 0) {
            return undefined;
        }

        // recompile due queries at now
        const kept = new Map<string, Dataflow>();
        const added = new Map<string, Dataflow>();
        const removed: [string, Dataflow][] = [];
        for (const [name, dataflow] of this.#dataflows) {
            if (due.has(name)) {
                const schedule = present(this.#schedules.get(name), `schedule for '${name}'`);
                removed.push([name, dataflow]);
                added.set(name, this.#compile(name, schedule.query));
            } else {
                kept.set(name, dataflow);
            }
        }

        return await this.#replace(kept, added, removed, position, true);
    }

    /** Start a run of the subscriber's audience as of a position, reading through the feed. */
    #run(position: LogPosition): Run {
        return new Run(this.#feed.database, position, this.#audience, [], this.#feed);
    }

    /** Split changes into runs of about a page that end with whole transactions. */
    static #chunks(changes: readonly Change[], pageSize: number): Change[][] {
        // close a run when it has a page and a transaction ends
        const runs: Change[][] = [];
        let run: Change[] = [];
        for (const [index, change] of changes.entries()) {
            run.push(change);
            const next = changes[index + 1];
            if (
                next === undefined ||
                (run.length >= pageSize && !Evaluation.#isSameTransaction(change, next))
            ) {
                runs.push(run);
                run = [];
            }
        }

        return runs;
    }

    /** Whether two changes belong to one transaction. */
    static #isSameTransaction(change: Change, next: Change): boolean {
        return change.transaction !== null && change.transaction === next.transaction;
    }
}

/** The difference between two query sets. */
export class QueryDifference {
    /** The queries in both sets. */
    readonly kept: Readonly<Record<string, Query>>;
    /** The new and changed queries. */
    readonly added: Readonly<Record<string, Query>>;
    /** The names of the removed and changed queries. */
    readonly removed: readonly string[];

    /** Create the difference. */
    private constructor(
        kept: Readonly<Record<string, Query>>,
        added: Readonly<Record<string, Query>>,
        removed: readonly string[],
    ) {
        this.kept = kept;
        this.added = added;
        this.removed = removed;
    }

    /** Compare two query sets, a changed query both removed and added. */
    static of(
        previous: Readonly<Record<string, Query>>,
        next: Readonly<Record<string, Query>>,
    ): QueryDifference {
        // sort the next queries into kept and added
        const kept: Record<string, Query> = {};
        const added: Record<string, Query> = {};
        for (const [name, query] of Object.entries(next)) {
            const prior = previous[name];
            if (prior !== undefined && QueryDifference.isAlike(prior, query)) {
                kept[name] = query;
            } else {
                added[name] = query;
            }
        }
        const removed = Object.keys(previous).filter((name) => !Object.hasOwn(kept, name));

        return new QueryDifference(kept, added, removed);
    }

    /** Decide whether two queries select the same rows, following the same relations. */
    static isAlike(left: Query, right: Query): boolean {
        return (
            left.relations === right.relations &&
            Dataflow.describe({ left }) === Dataflow.describe({ left: right })
        );
    }

    /** Whether the next set has every previous query. */
    get isAdditive(): boolean {
        return this.removed.length === 0;
    }

    /** Whether both sets are the same. */
    get isEmpty(): boolean {
        return this.removed.length === 0 && Object.keys(this.added).length === 0;
    }
}

/** A commit's recorded caller and request, filtered per stream audience before sending. */
export interface CommitRequest {
    /** The caller recorded on the begin entry. */
    readonly caller: string;
    /** The request recorded on the begin entry. */
    readonly request: string;
}

/** The pages decided after a sequence, in the order an evaluation decides them. */
export interface Advance {
    /** Its order among the evaluation's advances. */
    readonly index: number;
    /** The sequence it follows. */
    readonly from: number;
    /** The pages, complete at their positions. */
    readonly pages: readonly Page[];
    /** The recorded requests of the advance's commits, filtered per stream audience. */
    readonly commits: readonly CommitRequest[];
    /** The sequence the pages arrive at. */
    readonly sequence: number;
    /** The digest of the access that decided the rows there. */
    readonly access: string | undefined;
    /** When the audience's decisions expire. */
    readonly until: number | undefined;
}

/** A changed row's first and last image in a run of changes. */
interface Image {
    /** The row's table. */
    readonly table: Table;
    /** The row before the changes, absent for a row they insert. */
    readonly before: Row | null;
    /** The row after the changes, absent for a row they delete. */
    readonly after: Row | null;
}
