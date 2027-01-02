import {
    Condition,
    Key,
    TABLE,
    type Row,
    type Table,
    type Scalar,
    type ColumnValue,
    DatabaseError,
    Change,
    type LogPosition,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { canonicalize, nth, found, zip } from "@destack/schema";
import { type Audience, Watch } from "../feed/audience.ts";
import { Node } from "../query/node.ts";
import type { Query, Item } from "../query/query.ts";
import type { AggregateGroup } from "../query/aggregate.ts";
import { Aggregation, Mirror, Relation } from "./aggregation.ts";
import { SyncError } from "../error/error.ts";
import { Materialization } from "./materialization.ts";
import type { Arrangement } from "./filter.ts";
import type { Context, Pipeline } from "./pipeline.ts";
import { Run, type Transition } from "./run.ts";
import { type Span, TelemetryScope } from "@destack/telemetry";
import { PAGE_SIZE, Selection } from "./selection.ts";
import { Sink } from "./sink.ts";
import { Trace, type Upstream } from "./upstream.ts";

/** The runs of a dataflow: loading its rows, and applying committed changes. */
const RUN_KINDS = ["hydrate", "step"] as const;

/** The stages a run's rows pass: taken in as changes, decided, and sent. */
const ROW_STAGES = ["changed", "decided", "sent"] as const;
/** Prebuilt counter attribute records for every run kind and stage. */
const ROW_ATTRIBUTES = {
    hydrate: {
        changed: { "destack.dataflow.kind": "hydrate", "destack.dataflow.stage": "changed" },
        decided: { "destack.dataflow.kind": "hydrate", "destack.dataflow.stage": "decided" },
        sent: { "destack.dataflow.kind": "hydrate", "destack.dataflow.stage": "sent" },
    },
    step: {
        changed: { "destack.dataflow.kind": "step", "destack.dataflow.stage": "changed" },
        decided: { "destack.dataflow.kind": "step", "destack.dataflow.stage": "decided" },
        sent: { "destack.dataflow.kind": "step", "destack.dataflow.stage": "sent" },
    },
} as const;
/** The rows of an include without a partition, one shared list so equal reads share identity. */
const NO_ROWS: readonly Item[] = Object.freeze([]);

/** Queries compiled to one pipeline per node, current as of a log position. */
export class Dataflow implements Arrangement {
    /** The root nodes of the queries. */
    readonly roots: readonly Node[];
    /** Every node of the queries, roots first. */
    readonly nodes: readonly Node[];
    /** What the subscriber has. */
    readonly sink: Sink;
    /** Describe queries canonically without compiling nodes, for cache lookup. */
    static describe(queries: Readonly<Record<string, Query>>): string {
        return canonicalize(
            Object.entries(queries).map(([name, query]) => [name, Dataflow.#describeQuery(query)]),
        );
    }

    /** Describe one query canonically by its table, scopes, selection and included relations. */
    static #describeQuery(query: Query): unknown {
        const children = query.with;

        return {
            table: query.table[TABLE].sqlName,
            scopes:
                query.scopes === "every"
                    ? "every"
                    : query.scopes.length <= 1
                      ? query.scopes
                      : [...new Set(query.scopes)].toSorted(),
            where:
                query.where === undefined
                    ? null
                    : Condition.bind(query.where, (placeholder) => ({ placeholder })),
            orderBy: query.orderBy ?? null,
            limit: query.limit ?? null,
            limitBy: query.limitBy ?? null,
            extras: query.extras ?? null,
            aggregate: query.aggregate ?? null,
            permission: query.permission ?? null,
            with:
                children === undefined
                    ? null
                    : Object.fromEntries(
                          Object.entries(children).map(([name, selected]) => {
                              const target = query.relations?.get(query.table, name);

                              return [
                                  name,
                                  target === undefined
                                      ? (selected ?? null)
                                      : Dataflow.#describeQuery({
                                            ...(selected === undefined || selected === true
                                                ? {}
                                                : selected),
                                            table: target.table,
                                            scopes: query.scopes,
                                            ...(query.relations === undefined
                                                ? {}
                                                : { relations: query.relations }),
                                        }),
                              ];
                          }),
                      ),
        };
    }

    /** Describe query trees canonically. */
    static #described(roots: readonly Node[]): string {
        return canonicalize(roots.map((root) => [root.name, Dataflow.#describe(root)]));
    }

    /** The current log position, absent before the first hydration. */
    #position: LogPosition | undefined;
    /** Each root's items as last read, until a step or a load changes them. */
    readonly #read = new Map<string, Promise<readonly Item[]>>();
    /** What the pipelines share. */
    readonly #context: Context;
    /** Each node's pipeline, absent for stateless nodes. */
    readonly #pipelines: Map<Node, Pipeline>;
    /** The entries each selection's last read built. */
    readonly #materialized: Map<Selection, Materialization>;
    /** The row and aggregate pipelines, shallowest first. */
    readonly #steps: readonly Pipeline[];
    /** The relation pipelines, deepest first. */
    readonly #relations: readonly Relation[];
    /** The pipelines deciding rows one by one, by table. */
    readonly #deciding: Map<Table, Pipeline[]>;
    /** The aggregations counting by images. */
    readonly #linear: readonly Aggregation[];
    /** The aggregations a replica reads from its source. */
    readonly #mirrors: readonly Mirror[];
    /** The arrangement of a replica's relations. */
    readonly #trace: Trace | undefined;
    /** The relations a replica follows through its source, deepest first. */
    readonly #traced: readonly Node[];
    /** The tables and scopes the queries read. */
    readonly #reads: readonly Watch[];
    /** The canonical form of the queries. */
    readonly #queries: string;
    /** The most rows and groups the pipelines may know. */
    readonly #capacity: number | undefined;
    /** The spans and durations of the runs. */
    readonly #scope: TelemetryScope;
    /** The rows each run takes in, decides and sends, by kind and stage. */
    readonly #rows;

    /** Compile queries for an audience over a database or a replica. */
    constructor(
        queries: Readonly<Record<string, Query>>,
        options: {
            readonly audience: Audience;
            readonly database: DatabaseConnection;
            readonly upstream?: Upstream;
            readonly changesThrough: Context["changesThrough"];
            readonly isMaterialized?: boolean;
            readonly capacity?: number;
            readonly pageSize?: number;
        },
    ) {
        // start with empty state
        this.sink = new Sink();
        this.#pipelines = new Map<Node, Pipeline>();
        this.#materialized = new Map<Selection, Materialization>();
        this.#deciding = new Map<Table, Pipeline[]>();
        const { telemetry } = options.database.state.environment;
        this.#scope = TelemetryScope.of(import.meta.destack.package, telemetry);
        this.#rows = this.#scope.metric.counter("destack.dataflow.rows", {
            unit: "{row}",
            attributes: {
                "destack.dataflow.kind": RUN_KINDS,
                "destack.dataflow.stage": ROW_STAGES,
            },
        });

        // resolve the queries into trees
        const upstream = options.upstream;
        this.roots = Object.entries(queries).map(
            ([name, query]) =>
                new Node(name, query, query.scopes, (table, columns) =>
                    options.audience.guards(table, columns),
                ),
        );
        this.#queries = Dataflow.#described(this.roots);
        this.#capacity = options.capacity;
        this.nodes = this.roots.flatMap((root) => root.nodes());
        this.#trace = upstream === undefined ? undefined : new Trace(upstream);
        this.#context = {
            audience: options.audience,
            sink: this.sink,
            arrangement: this,
            upstream,
            database: options.database,
            isMaterialized: options.isMaterialized ?? false,
            pageSize: options.pageSize ?? PAGE_SIZE,
            changesThrough: options.changesThrough,
        };
        this.#reads = this.nodes.flatMap((node) => Dataflow.#watches(node));

        // refuse unlogged watched tables and concealable columns
        this.#requireLogged();
        this.#requireUnconcealable(options.audience);

        // build each node's pipeline and link them
        this.#build(upstream);
        this.#link();

        // order the pipelines by kind and depth
        const pipelines = [...this.#pipelines.values()];
        this.#steps = pipelines
            .filter((pipeline) => !(pipeline instanceof Relation))
            .toSorted((left, right) => left.node.depth - right.node.depth);
        this.#relations = pipelines
            .filter((pipeline): pipeline is Relation => pipeline instanceof Relation)
            .toSorted((left, right) => right.node.depth - left.node.depth);
        this.#linear = pipelines.filter((pipeline) => Dataflow.#isLinear(pipeline));
        this.#mirrors = pipelines.filter(
            (pipeline): pipeline is Mirror => pipeline instanceof Mirror,
        );
        this.#traced = this.nodes
            .filter((node) => node.kind === "relation" && !this.#pipelines.has(node))
            .toSorted((left, right) => right.depth - left.depth);
    }

    /** Refuse watched tables the log leaves out. */
    #requireLogged(): void {
        for (const watch of this.watches()) {
            if (watch.table[TABLE].retention === "none") {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `watched table '${watch.table[TABLE].name}' is invalid: not logged`,
                );
            }
        }
    }

    /** Refuse nodes reading columns the audience may conceal. */
    #requireUnconcealable(audience: Audience): void {
        for (const node of this.nodes) {
            const concealable = audience.concealable(node.table, node.permission);
            const read = node.reads().filter((name) => concealable.includes(name));
            if (read.length > 0) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `query '${node.name}' is invalid: reads concealable columns '${read.join(", ")}' of '${node.table[TABLE].name}'`,
                );
            }
        }
    }

    /** Build the pipeline of each stateful node. */
    #build(upstream: Upstream | undefined): void {
        for (const node of this.nodes) {
            const pipeline = this.#pipeline(node, upstream);
            if (pipeline !== undefined) {
                this.#pipelines.set(node, pipeline);
            }
        }
    }

    /** Link each pipeline to its parent and children and index the deciding ones by table. */
    #link(): void {
        for (const [node, pipeline] of this.#pipelines) {
            // link the parent and children
            pipeline.parent =
                node.parent === undefined ? undefined : this.#pipelines.get(node.parent);
            pipeline.children = node.children.map((child) => this.#pipelines.get(child));

            // index a pipeline deciding rows one by one
            const isDeciding =
                pipeline instanceof Selection ||
                (pipeline instanceof Aggregation && pipeline.isTracked);
            if (isDeciding) {
                this.#deciding.set(node.table, [
                    ...(this.#deciding.get(node.table) ?? []),
                    pipeline,
                ]);
            }
        }
    }

    /** The current log position, absent before the first hydration. */
    get position(): LogPosition | undefined {
        return this.#position;
    }

    /** Move to a later position of the same epoch without watched changes. */
    advance(position: LogPosition): void {
        this.#position = position;
    }

    /** The name of the queries and the audience. */
    get key(): string {
        return `${this.#queries}\n${this.#context.audience.key}`;
    }

    /** List the tables and scopes the dataflow reads. */
    watches(): Watch[] {
        const reads = this.reads();
        const tables = new Set(reads.map((watch) => watch.table));

        return [...reads, ...this.#context.audience.watches(tables)];
    }

    /** List the tables and scopes the queries read, beside the audience's. */
    reads(): Watch[] {
        return [...this.#reads, ...(this.#context.upstream?.watches ?? [])];
    }

    /** The rows and groups the pipelines know. */
    get size(): number {
        let size = 0;
        for (const pipeline of this.#pipelines.values()) {
            size += pipeline.size;
        }

        return size;
    }

    /** Forget everything and select nothing as of a position. */
    forget(position: LogPosition): void {
        // select nothing as of the position, forgetting the items read
        this.#position = position;
        this.#read.clear();
        for (const pipeline of this.#pipelines.values()) {
            pipeline.forget();
        }
        this.sink.forget();
        this.#trace?.forget();
    }

    /** Whether the queries decide each row by itself, without includes, relations or aggregates. */
    get isRowwise(): boolean {
        return this.nodes.every(
            (node) =>
                node.children.length === 0 &&
                node.relations.length === 0 &&
                node.aggregate === undefined &&
                node.limit === undefined,
        );
    }

    /** Select the rows of a table the queries' roots have at a run's position. */
    async select(table: Table, rows: readonly Row[], run: Run): Promise<Row[]> {
        // keep the visible rows any root over the table lets in
        const kept = new Set<Row>();
        for (const root of this.roots.filter((node) => node.table === table)) {
            for (const row of await found(this.#pipelines, root).filter.prepare(rows, run)) {
                kept.add(row);
            }
        }

        return rows.filter((row) => kept.has(row));
    }

    /** Select every root's rows and results as of a run's position, yielding after each page. */
    hydrate(run: Run, start?: Row): Promise<AsyncGenerator<void>> {
        // forget the items read, then run the pages in the run's span, which ends once the reader takes the last page
        this.#read.clear();

        // name each node with what holds rows between changes: includes, relations, aggregates, limits
        const nodes = this.nodes.map((node) =>
            [
                node.name,
                ...node.children.map((child) => `include ${child.name}`),
                ...node.relations.map((relation) => `relation ${relation.name}`),
                ...(node.aggregate === undefined ? [] : ["aggregate"]),
                ...(node.limit === undefined ? [] : ["limit"]),
            ].join(" "),
        );

        return this.#scope.span(
            "destack.dataflow.hydrate",
            { "destack.dataflow.nodes": nodes },
            () => this.#hydrate(run, start),
        );
    }

    /** Select the roots' rows a page at a time, measuring every relation first. */
    async *#hydrate(run: Run, start?: Row): AsyncGenerator<void> {
        // measure every relation first
        for (const relation of this.#relations) {
            await relation.hydrate(run);
        }
        for (const root of this.roots) {
            // open the root's partitions, one for each group its limit counts by
            const pipeline = found(this.#pipelines, root);
            const isGrouped = root.limitBy.length > 0 && pipeline instanceof Selection;
            if (isGrouped) {
                pipeline.openGroups(run);
            } else {
                pipeline.openRoot(start);
            }

            // count an aggregate or fill the windows
            if (root.aggregate !== undefined || root.limit !== undefined) {
                if (!isGrouped) {
                    run.work(pipeline).opened.set("", null);
                }
                await this.#settle(run);
                await this.sink.emit(run);
                yield;
                continue;
            }

            // select the root's rows a page at a time
            if (!(pipeline instanceof Selection)) {
                throw new TypeError(`root '${root.name}' selects rows but has no selection`);
            }
            let after = start;
            for (let isDone = false; !isDone;) {
                const rows = await pipeline.page(after, run);
                isDone = rows.length < this.#context.pageSize;
                after = rows.at(-1);
                await this.#settle(run);
                await this.sink.emit(run);
                yield;
            }
        }
        this.#position = run.position;
        this.#requireCapacity();

        // count the rows on the run's span, active while the pages run
        this.#count(this.#scope.span.current(), "hydrate", run);
    }

    /** Select every root's rows and results in a run. */
    async load(run: Run, start?: Row): Promise<void> {
        // forget everything and select every batch in the run
        this.forget(run.position);
        const batches = await this.hydrate(run, start);
        while ((await batches.next()).done !== true) {
            // select every batch
        }
    }

    /** Advance the dataflow's position without stepping. */
    move(position: LogPosition): void {
        this.#position = position;
    }

    /** Apply a run of committed changes. */
    step(run: Run): Promise<void> {
        return this.#scope.span("destack.dataflow.step", {}, async (span) => {
            await this.#step(run);
            this.#count(span, "step", run);
        });
    }

    /** Count the rows a run took in, decided and sent on its span and the counter. */
    #count(span: Span | undefined, kind: (typeof RUN_KINDS)[number], run: Run): void {
        // count the rows on the counter with prebuilt attributes
        const attributes = ROW_ATTRIBUTES[kind];
        const changed = run.changes.length;
        const decided = run.decided;
        const sent = run.patch.size;
        this.#rows.add(changed, attributes.changed);
        this.#rows.add(decided, attributes.decided);
        this.#rows.add(sent, attributes.sent);

        // attach the counts only when the span is recording
        if (span?.isRecording() === true) {
            span.setAttribute("destack.dataflow.changed", changed);
            span.setAttribute("destack.dataflow.decided", decided);
            span.setAttribute("destack.dataflow.sent", sent);
        }
    }

    /** Decide each changed row, then emit the patch. */
    async #step(run: Run): Promise<void> {
        // forget the items read, which the changes may change, and take each changed row's first and last image
        this.#read.clear();
        const transitions = new Map<Table, Map<string, Transition>>();
        for (const change of run.changes) {
            const rows = transitions.get(change.table) ?? new Map<string, Transition>();
            transitions.set(change.table, rows);
            const key = Key.name(change.table, change.key);
            const known = rows.get(key);
            rows.set(key, {
                before: known === undefined ? Change.before(change) : known.before,
                after: Change.after(change),
            });
        }

        // decide each changed row and the rows it moves again
        for (const [table, rows] of transitions) {
            for (const [key, { before, after }] of rows) {
                run.changed.add(key);
                this.#mark(run, table, key, after);
                await this.#moved(run, table, before, after, false);
            }
        }

        // measure the relations the source measured and those the replica measures itself
        await this.#trace?.relate(
            this.#traced,
            (relation) => this.#pipelines.get(relation.link().parent),
            run,
        );
        for (const relation of this.#relations) {
            await relation.step(run.work(relation), run);
        }
        await this.#settle(run);
        for (const aggregation of this.#linear) {
            await aggregation.tally(run);
        }

        // read a replica's changed aggregates again
        await this.#refreshMirrors(run);
        await this.sink.emit(run);
        this.#position = run.position;
        this.#requireCapacity();
    }

    /** Read again the groups of each mirror whose table or source groups a run changed. */
    async #refreshMirrors(run: Run): Promise<void> {
        for (const mirror of this.#mirrors) {
            // require the upstream the mirror reads
            const upstream = this.#context.upstream;
            if (upstream === undefined) {
                throw new TypeError(
                    `mirror '${mirror.node.name}' reads groups but has no upstream`,
                );
            }

            // refresh a mirror whose rows or groups changed
            const isChanged = run.changes.some(
                (change) =>
                    change.table === mirror.node.table ||
                    upstream.group(change)?.query === mirror.node.name,
            );
            if (isChanged) {
                await mirror.refresh(run);
            }
        }
    }

    /** Read a root's current items with their includes, kept until the rows change. */
    read(name: string): Promise<readonly Item[]> {
        // take the items read since the last change, else nest them
        const known = this.#read.get(name);
        if (known !== undefined) {
            return known;
        }
        const pipeline = this.#root(name);
        if (!(pipeline instanceof Selection)) {
            throw new TypeError(`dataflow query '${name}' reads groups, not rows`);
        }
        const items = this.#nest(pipeline, [""]).then((nested) => found(nested, ""));
        this.#read.set(name, items);

        // forget a read that failed, so the next one nests again
        items.catch(() => {
            if (this.#read.get(name) === items) {
                this.#read.delete(name);
            }
        });

        return items;
    }

    /** Read an aggregate root's current groups. */
    async results(name: string): Promise<readonly AggregateGroup[]> {
        const pipeline = this.#root(name);
        if (pipeline instanceof Selection) {
            throw new TypeError(`dataflow query '${name}' reads rows, not groups`);
        }

        return Dataflow.#groups(pipeline, "").map(({ group, values }) => ({ group, values }));
    }

    /** Find a root's pipeline, requiring a materialized dataflow. */
    #root(name: string): Pipeline {
        // require a materialized dataflow
        if (!this.#context.isMaterialized) {
            throw new TypeError(
                "cannot read results of a dataflow that does not materialize its rows",
            );
        }
        const root = this.roots.find((entry) => entry.name === name);
        if (root === undefined) {
            throw new TypeError(`dataflow has no query '${name}'`);
        }

        return found(this.#pipelines, root);
    }

    /** Look up a relation's measures of the rows referencing a parent value. */
    measured(
        relation: Node,
        value: ColumnValue | undefined,
        run: Run,
    ): Readonly<Record<string, Scalar>> {
        // read the source's measures or the relation's tally of the parent value
        const pipeline = this.#pipelines.get(relation);
        if (this.#trace !== undefined && pipeline === undefined) {
            return this.#trace.measured(relation, value, run);
        } else if (!(pipeline instanceof Relation)) {
            throw new TypeError(`relation '${relation.name}' has no relation pipeline`);
        }
        const tally = pipeline.tallies.get(JSON.stringify(relation.groupFor(value)));

        return tally === undefined || tally.isEmpty ? {} : tally.values();
    }

    /** Read the source's measures of a node's relations the source measured. */
    async prepare(node: Node, _rows: readonly Row[], run: Run): Promise<void> {
        await this.#trace?.read(
            node.relations.filter((relation) => !this.#pipelines.has(relation)),
            run,
        );
    }

    /** Build a node's pipeline: a relation's, an aggregate's or a selection's. */
    #pipeline(node: Node, upstream: Upstream | undefined): Pipeline | undefined {
        const isMeasured = upstream !== undefined && upstream.isMeasured?.(node) !== false;

        // follow a relation here unless its upstream traces it
        if (node.kind === "relation") {
            return isMeasured ? undefined : new Relation(node, this.#context);
        }
        // measure an aggregate here or mirror the upstream's measures
        else if (node.aggregate !== undefined) {
            return isMeasured
                ? new Mirror(node, this.#context)
                : new Aggregation(node, this.#context);
        }
        // select rows unless the node sits below an aggregate
        else {
            return node.hasRows ? new Selection(node, this.#context) : undefined;
        }
    }

    /** Describe the pipelines. */
    inspect(): DataflowInspection {
        return {
            ...(this.#position === undefined ? {} : { position: this.#position }),
            size: this.size,
            ...(this.#capacity === undefined ? {} : { capacity: this.#capacity }),
            pipelines: [...this.#pipelines.values()].map((pipeline) => ({
                node: pipeline.node.name,
                kind: Dataflow.#pipelineKind(pipeline),
                path: pipeline.node.path?.kind ?? "root",
                partitions: pipeline.partitions.size,
                members: pipeline.members.size,
                size: pipeline.size,
            })),
        };
    }

    /** Require the pipelines to stay within the capacity, shedding counted extreme values first. */
    #requireCapacity(): void {
        // shed the counted extreme values, whose groups recount a lost extreme from the database
        if (this.#capacity !== undefined && this.size > this.#capacity) {
            for (const pipeline of this.#pipelines.values()) {
                if (pipeline instanceof Aggregation) {
                    pipeline.shed();
                }
            }
        }

        // refuse rows and groups beyond the capacity
        const size = this.size;
        if (this.#capacity !== undefined && size > this.#capacity) {
            throw SyncError.of(
                "CAPACITY_EXHAUSTED",
                `query state exceeds capacity ${this.#capacity} with ${size} rows and groups`,
            );
        }
    }

    /** Step every pipeline with work and show the relation groups. */
    async #settle(run: Run): Promise<void> {
        for (const pipeline of this.#steps) {
            const work = run.pipelines.get(pipeline);
            if (work !== undefined) {
                run.pipelines.delete(pipeline);
                await pipeline.step(work, run);
            }
        }
        for (const relation of this.#relations) {
            const work = run.pipelines.get(relation);
            if (work !== undefined) {
                run.pipelines.delete(relation);
                relation.show(work, run);
            }
        }
    }

    /** Decide a row again at every pipeline of its table. */
    #mark(run: Run, table: Table, key: string, row: Row | null): void {
        for (const pipeline of this.#deciding.get(table) ?? []) {
            run.work(pipeline).dirty.set(key, row);
        }
    }

    /** Decide again the rows a changed row moves through each pipeline's path. */
    async #moved(
        run: Run,
        table: Table,
        before: Row | null,
        after: Row | null,
        isAccess: boolean,
    ): Promise<void> {
        for (const pipeline of [...this.#steps, ...this.#relations]) {
            const dirty = new Map<string, Row | null>();
            await pipeline.input.moves(table, before, after, isAccess, run, dirty);
            for (const [key, row] of dirty) {
                run.work(pipeline).dirty.set(key, row);
            }
        }
    }

    /** Read a selection's rows in order, without concealed columns and with includes nested. */
    async #nest(
        pipeline: Selection,
        names: readonly string[],
    ): Promise<Map<string, readonly Item[]>> {
        // order every partition's keys by placing the rows changed since the last read
        const node = pipeline.node;
        const materialization = this.#materialization(pipeline);
        const rowOf = (key: string) => {
            const row = found(pipeline.members, key).row;
            if (row === undefined) {
                throw new TypeError(`member '${key}' of '${node.name}' has no row`);
            }

            return row;
        };
        const compare = (left: Row, right: Row) => node.compare(left, right);
        const orders = names.map((name) =>
            materialization.order(name, pipeline.keys(name), rowOf, compare),
        );

        // read the concealed columns of every selected row
        const current = this.#position;
        if (current === undefined) {
            throw new TypeError("cannot read dataflow rows before the first hydration");
        }
        const rows = orders.map((keys) => keys.map(rowOf));
        const concealed = await this.#context.audience.conceals(node.table, rows.flat(), current);

        // read each include's items or groups by each row's partition
        const { included, measured } = await this.#includes(
            pipeline,
            orders,
            rows,
            materialization,
        );

        // take each unchanged entry and list again, building only the changed ones
        let offset = 0;
        const lists = zip(names, zip(orders, rows)).map(([name, [keys, listed]], position) => {
            const entries = zip(keys, listed).map(([key, row], index) =>
                materialization.entry(
                    node.table,
                    key,
                    row,
                    nth(concealed, offset++),
                    included.map(
                        ({ name: include, items }) =>
                            [include, nth(nth(items, position), index)] as const,
                    ),
                    measured.map(
                        ({ name: include, groups }) =>
                            [include, nth(nth(groups, position), index)] as const,
                    ),
                ),
            );

            return materialization.list(name, entries);
        });
        materialization.prune(pipeline.members, pipeline.partitions);

        return new Map(zip(names, lists));
    }

    /** Read the materialization of a selection's last read, starting one on the first. */
    #materialization(pipeline: Selection): Materialization {
        // reuse the last read's
        const known = this.#materialized.get(pipeline);
        if (known !== undefined) {
            return known;
        }
        const started = new Materialization();
        this.#materialized.set(pipeline, started);

        return started;
    }

    /** Read each include's nested items or groups, by the partition of each selected row. */
    async #includes(
        pipeline: Selection,
        orders: readonly (readonly string[])[],
        rows: readonly (readonly Row[])[],
        materialization: Materialization,
    ): Promise<{
        readonly included: { readonly name: string; readonly items: (readonly Item[])[][] }[];
        readonly measured: {
            readonly name: string;
            readonly groups: (readonly AggregateGroup[])[][];
        }[];
    }> {
        // collect the includes in child order
        const node = pipeline.node;
        const included: { readonly name: string; readonly items: (readonly Item[])[][] }[] = [];
        const measured: {
            readonly name: string;
            readonly groups: (readonly AggregateGroup[])[][];
        }[] = [];
        for (const [child, pipelined] of zip(node.children, pipeline.children)) {
            // list each selected row's partition of the include
            if (child.kind !== "include" || pipelined === undefined) {
                continue;
            }
            const name = child.name.slice(node.name.length + 1);
            const partitions = Dataflow.#partitionNames(child, rows);

            // take the nested items of each row's partition
            if (pipelined instanceof Selection) {
                included.push({ name, items: await this.#nestedItems(pipelined, partitions) });
            }
            // reuse equal groups as the last read had them
            else {
                const groups = Dataflow.#reuseEqualGroups(
                    child,
                    pipelined,
                    name,
                    partitions,
                    orders,
                    materialization,
                );
                measured.push({ name, groups });
            }
        }

        return { included, measured };
    }

    /** Read the nested items of each selected row's partition of an include. */
    async #nestedItems(
        pipeline: Selection,
        partitions: readonly (readonly (string | undefined)[])[],
    ): Promise<(readonly Item[])[][]> {
        // nest every named partition once
        const named = [...new Set(partitions.flat().filter((entry) => entry !== undefined))];
        const nested = await this.#nest(pipeline, named);

        return partitions.map((list) =>
            list.map((partition) =>
                partition === undefined ? NO_ROWS : (nested.get(partition) ?? NO_ROWS),
            ),
        );
    }

    /** Decide whether a pipeline is an aggregation counting by images. */
    static #isLinear(pipeline: Pipeline): pipeline is Aggregation {
        return (
            pipeline instanceof Aggregation &&
            !(pipeline instanceof Relation) &&
            !pipeline.isTracked
        );
    }

    /** List the tables and scopes a node reads. */
    static #watches(node: Node): Watch[] {
        return [
            { table: node.table, scopes: node.scopes },
            ...(node.path?.kind === "junction"
                ? [{ table: node.path.table, scopes: node.scopes }]
                : []),
        ];
    }

    /** Read each selected row's partition of an include. */
    static #partitionNames(
        child: Node,
        rows: readonly (readonly Row[])[],
    ): (string | undefined)[][] {
        return rows.map((list) =>
            list.map((row) => {
                const value = child.partitionValue(row);

                return Dataflow.#isPresent(value) ? child.partition(value) : undefined;
            }),
        );
    }

    /** Read an aggregate include's groups per selected row and reuse equal ones. */
    static #reuseEqualGroups(
        child: Node,
        pipeline: Pipeline,
        name: string,
        partitions: readonly (readonly (string | undefined)[])[],
        orders: readonly (readonly string[])[],
        materialization: Materialization,
    ): (readonly AggregateGroup[])[][] {
        return zip(partitions, orders).map(([list, keys]) =>
            zip(list, keys).map(([partition, key]) => {
                // reuse the previous groups when equal
                const groups = Dataflow.#measures(child, pipeline, partition);
                const previous = materialization.previous(key, name);
                const isUnchanged =
                    previous !== undefined && Materialization.isSame(previous, groups);

                return isUnchanged ? previous : groups;
            }),
        );
    }

    /** Read an aggregate include's groups for a row's partition, a whole include as one group. */
    static #measures(
        child: Node,
        pipeline: Pipeline,
        name: string | undefined,
    ): readonly AggregateGroup[] {
        // list the partition's groups
        const aggregate = child.aggregate;
        if (aggregate === undefined) {
            throw new TypeError(`include '${child.name}' has no measures`);
        }
        const partitionName = child.link().partitionName;
        const listed = (name === undefined ? [] : Dataflow.#groups(pipeline, name)).map(
            ({ group: { [partitionName]: _joined, ...group }, values }) => ({ group, values }),
        );

        // take the one group's measures
        return aggregate.groupBy === undefined || aggregate.groupBy.length === 0
            ? [{ group: {}, values: listed[0]?.values ?? child.emptyValues() }]
            : listed;
    }

    /** Read an aggregate pipeline's groups in one partition. */
    static #groups(pipeline: Pipeline, name: string): AggregateGroup[] {
        // read the mirrored or counted groups
        const node = pipeline.node;
        let groups: AggregateGroup[];
        if (pipeline instanceof Mirror) {
            groups = pipeline.groups();
        } else if (pipeline instanceof Aggregation) {
            groups = [...pipeline.tallies.values()]
                .filter((tally) => !tally.isEmpty)
                .map((tally) => ({ group: tally.group, values: tally.values() }));
        } else {
            throw new TypeError(`node '${node.name}' has groups without an aggregate pipeline`);
        }

        // order the partition's groups
        const partitionName = node.path === undefined ? undefined : node.link().partitionName;

        return groups
            .filter(
                ({ group }) =>
                    partitionName === undefined || JSON.stringify(group[partitionName]) === name,
            )
            .toSorted((left, right) =>
                canonicalize(left.group) < canonicalize(right.group) ? -1 : 1,
            );
    }

    /** Whether a value is present. */
    static #isPresent(value: unknown): boolean {
        return value !== null && value !== undefined;
    }

    /** Read the watched changes between two sequences from the log, absent once compacted. */
    static changesThrough(database: DatabaseConnection): Context["changesThrough"] {
        return async (watches, after, through) => {
            // read the scopes the watches read, every scope when one reads them all
            const scopes = Watch.scopes(watches);
            const tables = [...new Set(watches.map((entry) => entry.table))];
            try {
                return await database.log.range(
                    { tables, after, ...(scopes === undefined ? {} : { scopes }) },
                    through,
                );
            } catch (error) {
                if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    return undefined;
                }
                throw error;
            }
        };
    }

    /** Describe a resolved query tree in JSON, as a dataflow's identity. */
    static #describe(node: Node): unknown {
        return {
            selection: node.selection,
            limit: node.limit ?? null,
            limitBy: node.limitBy,
            aggregate: node.aggregate ?? null,
            children: node.children.map((child) => [child.kind, Dataflow.#describe(child)]),
        };
    }

    /** Name a pipeline's kind as an inspection reports it. */
    static #pipelineKind(pipeline: Pipeline): DataflowInspection["pipelines"][number]["kind"] {
        // label each pipeline class
        if (pipeline instanceof Selection) {
            return "selection";
        } else if (pipeline instanceof Relation) {
            return "relation";
        } else if (pipeline instanceof Aggregation) {
            return "aggregation";
        } else {
            return "mirror";
        }
    }
}

/** The inspection of a dataflow. */
export interface DataflowInspection {
    /** The current log position. */
    readonly position?: LogPosition;
    /** The rows and groups the pipelines know. */
    readonly size: number;
    /** The most rows and groups they may know. */
    readonly capacity?: number;
    /** Each node's pipeline. */
    readonly pipelines: readonly {
        /** The node's path of names. */
        readonly node: string;
        /** What the pipeline stores. */
        readonly kind: "selection" | "aggregation" | "relation" | "mirror";
        /** How the node's rows get to their partitions. */
        readonly path: string;
        /** The open partitions. */
        readonly partitions: number;
        /** The selected rows. */
        readonly members: number;
        /** The window rows or groups the pipeline knows. */
        readonly size: number;
    }[];
}
