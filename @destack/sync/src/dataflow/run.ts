import {
    and,
    combine,
    sql,
    Key,
    TABLE,
    type Row,
    type ColumnValue,
    type SQL,
    type Table,
    Condition,
    Predicate,
    type Scalar,
    type LogPosition,
    type Change,
} from "@destack/db";
import { canonicalize } from "@destack/schema";
import type { DatabaseConnection, Snapshot, WindowRead, RelationView } from "@destack/db/database";
import type { Node } from "../query/node.ts";
import { Visibility } from "../query/visibility.ts";
import { type Audience, Watch } from "../feed/audience.ts";
import { type RunCache, LogCache } from "./cache.ts";
import type { Filter } from "./filter.ts";
import type { Pipeline } from "./pipeline.ts";
import { Patch } from "./sink.ts";
import { Tally, type TallyReading } from "./tally.ts";

/** The most values in one batched read, bounded by the parameter budget. */
const BATCH_VALUES = 500;

/** One step of a dataflow: the database at one position, its decisions, and its page. */
export class Run {
    /** The connection the run reads through, counting its operations. */
    readonly database: DatabaseConnection;
    /** The position the run reads at. */
    readonly position: LogPosition;
    /** The windows and encodings shared among runs. */
    readonly #cache: RunCache;
    /** The database as of the position. */
    readonly #snapshot: Snapshot;
    /** Whether the run reads a moment a call requires, whose rows the access then decides. */
    readonly #isPast: boolean;
    /** Who the dataflow serves. */
    readonly #audience: Audience;
    /** The committed changes the step applies, in commit order. */
    readonly changes: readonly Change[];
    /** The page the run fills. */
    readonly patch: Patch;
    /** The rows the audience decides again, by table and key. */
    readonly affected: Map<Table, Map<string, Row>>;
    /** The keys of rows whose readable columns or access the run changed. */
    readonly changed: Set<string>;
    /** What each pipeline has to do. */
    readonly pipelines: Map<Pipeline, Work>;
    /** The presences of the rows the run touched, by key. */
    readonly presences: Map<string, Presence>;
    /** The rows the run's pipelines decided. */
    decided: number;
    /** The pending visibility decision of each row, by the permission it is decided under. */
    readonly #deciding: Map<string | undefined, WeakMap<Row, Promise<void>>>;
    /** Each row's decided visibility, by the permission it is decided under. */
    readonly #visible: Map<string | undefined, WeakMap<Row, boolean>>;
    /** The conditions of the rows the audience may show, by table and scope. */
    readonly #candidates: Map<string, Promise<"all" | SQL>>;
    /** The conditions of the related rows the audience shows, by table and condition. */
    readonly #readable: Map<string, Promise<SQL>>;
    /** The tallies of each aggregate, by selection. */
    readonly #tallies: Map<string, Promise<ReadonlyMap<string, Tally>>>;
    /** The rows of each table whose visibility changed since the position, at its latest head. */
    readonly #deltas: Map<Table, Delta>;
    /** The rows each relation-reading filter resolved in this run. */
    readonly #resolved: Map<Filter, WeakMap<Row, Row>>;

    /** Start a run as of a position, reading through a cache. */
    constructor(
        database: DatabaseConnection,
        position: LogPosition,
        audience: Audience,
        changes: readonly Change[] = [],
        cache: RunCache = new LogCache(database),
        snapshot?: Snapshot,
        base?: Run,
    ) {
        // read the database as of the position
        this.database = database;
        this.position = position;
        this.#cache = cache;
        this.#snapshot = snapshot ?? cache.at(position);
        this.#isPast = base === undefined ? snapshot?.position !== undefined : base.#isPast;

        // start with empty state
        this.patch = new Patch();
        this.affected = new Map<Table, Map<string, Row>>();
        this.changed = new Set<string>();
        this.pipelines = new Map<Pipeline, Work>();
        this.presences = new Map<string, Presence>();
        this.decided = 0;

        // share the reads of a run at the same position
        this.#candidates =
            base === undefined ? new Map<string, Promise<"all" | SQL>>() : base.#candidates;
        this.#readable = base === undefined ? new Map<string, Promise<SQL>>() : base.#readable;
        this.#tallies =
            base === undefined
                ? new Map<string, Promise<ReadonlyMap<string, Tally>>>()
                : base.#tallies;
        this.#deltas = base === undefined ? new Map<Table, Delta>() : base.#deltas;
        this.#deciding =
            base === undefined
                ? new Map<string | undefined, WeakMap<Row, Promise<void>>>()
                : base.#deciding;
        this.#visible =
            base === undefined
                ? new Map<string | undefined, WeakMap<Row, boolean>>()
                : base.#visible;
        this.#resolved = new Map<Filter, WeakMap<Row, Row>>();

        // store the audience and the changes
        this.#audience = audience;
        this.changes = changes;
    }

    /** Start a run as the database's open transaction reads it now. */
    static async latest(database: DatabaseConnection, audience: Audience): Promise<Run> {
        const position = await database.log.position();

        return new Run(database, position, audience, [], undefined, database.snapshot());
    }

    /** Start a run as a snapshot reads, or as the open transaction reads now without one. */
    static async of(
        database: DatabaseConnection,
        snapshot: Snapshot | undefined,
        audience: Audience,
    ): Promise<Run> {
        return snapshot === undefined
            ? Run.latest(database, audience)
            : new Run(
                  database,
                  snapshot.position ?? (await database.log.position()),
                  audience,
                  [],
                  undefined,
                  snapshot,
              );
    }

    /** Start the same run with some changes, deciding each row once for both. */
    with(changes: readonly Change[] = []): Run {
        return new Run(
            this.database,
            this.position,
            this.#audience,
            changes,
            this.#cache,
            this.#snapshot,
            this,
        );
    }

    /** Decide many rows' visibility at once, under a query's permission too. */
    async decide(table: Table, rows: readonly Row[], permission?: string): Promise<void> {
        // ask the audience about the undecided rows in one call
        const deciding = Run.#under(this.#deciding, permission);
        const visible = Run.#under(this.#visible, permission);
        const pending = rows.filter((row) => !deciding.has(row));
        let decided: Promise<void> | undefined;
        if (pending.length > 0) {
            decided = this.#audience
                .visible(table, pending, this.position, permission)
                .then((shown) => {
                    for (const [index, row] of pending.entries()) {
                        visible.set(row, shown.has(index));
                    }
                });
            for (const row of pending) {
                deciding.set(row, decided);
            }
        }

        // wait directly when every row joined the new decision batch
        if (decided !== undefined && pending.length === rows.length) {
            await decided;

            return;
        }

        // wait for every row's decision
        await Promise.all(
            new Set(
                rows.map((row) => {
                    const decision = deciding.get(row);
                    if (decision === undefined) {
                        throw new TypeError("a row has a decision that nobody requested");
                    }

                    return decision;
                }),
            ),
        );
    }

    /** Match the rows the audience may show, cached for the run. */
    candidates(...read: Parameters<Audience["candidates"]>): Promise<"all" | SQL> {
        return Run.#once(this.#candidates, read, () => this.#audience.candidates(...read));
    }

    /** Match the related rows the audience shows, cached for the run. */
    readable(...read: Parameters<Audience["readable"]>): Promise<SQL> {
        return Run.#once(this.#readable, read, () => this.#audience.readable(...read));
    }

    /** Read a condition on first use. */
    static #once<Value>(
        known: Map<string, Value>,
        [table, ...rest]: readonly [Table, ...unknown[]],
        read: () => Value,
    ): Value {
        // read the condition once per name
        const name = canonicalize([table[TABLE].sqlName, ...rest.map((each) => each ?? null)]);
        const value = known.get(name) ?? read();
        known.set(name, value);

        return value;
    }

    /** Read a decided row's visibility under a permission. */
    isVisible(row: Row, permission?: string): boolean {
        const visible = Run.#under(this.#visible, permission).get(row);
        if (visible === undefined) {
            throw new TypeError("cannot read a row's visibility before it is decided");
        }

        return visible;
    }

    /** Filter the visible rows of a table, under a query's permission too. */
    async seen(table: Table, rows: readonly Row[], permission?: string): Promise<Row[]> {
        await this.decide(table, rows, permission);

        return rows.filter((row) => this.isVisible(row, permission));
    }

    /** Read the decisions under a permission, the listing alone without one. */
    static #under<Value>(
        decisions: Map<string | undefined, WeakMap<Row, Value>>,
        permission: string | undefined,
    ): WeakMap<Row, Value> {
        // add the permission's decisions on first use
        let under = decisions.get(permission);
        if (under === undefined) {
            under = new WeakMap<Row, Value>();
            decisions.set(permission, under);
        }

        return under;
    }

    /** Read a pipeline's work in this run. */
    work(pipeline: Pipeline): Work {
        let work = this.pipelines.get(pipeline);
        if (work === undefined) {
            work = { opened: new Map(), closed: new Set(), dirty: new Map() };
            this.pipelines.set(pipeline, work);
        }

        return work;
    }

    /** Read the rows a relation-reading filter resolved in this run. */
    resolvedBy(filter: Filter): WeakMap<Row, Row> {
        let resolved = this.#resolved.get(filter);
        if (resolved === undefined) {
            resolved = new WeakMap();
            this.#resolved.set(filter, resolved);
        }

        return resolved;
    }

    /** Read the rows of a table matching each match's values, aligned with the matches. */
    async lookup(table: Table, matches: readonly Row[]): Promise<(readonly Row[])[]> {
        // take the values of each complete match
        const columns = Object.keys(matches[0] ?? {});
        const tuples = matches.map((match) => Run.#tuple(table, columns, match));
        const complete = tuples.filter((tuple) => tuple !== undefined);

        // read their rows, none for the others
        const read = (await this.#snapshot.lookup(table, columns, complete)).values();

        return tuples.map((tuple) => (tuple === undefined ? [] : (read.next().value ?? [])));
    }

    /** Read rows of a table by key, aligned with the keys. */
    async keyed(table: Table, keys: readonly Row[]): Promise<(Row | null)[]> {
        const columns = table[TABLE].key;
        const read = await this.lookup(
            table,
            keys.map((key) =>
                Object.fromEntries(
                    columns.map((column) => [column, Key.value(table, key, column)]),
                ),
            ),
        );

        return read.map(([row = null]) => row);
    }

    /** Read one row by its key. */
    async row(table: Table, key: Row): Promise<Row | null> {
        const [row = null] = await this.keyed(table, [key]);

        return row;
    }

    /** Read a table's rows matching a condition on its columns. */
    matching(table: Table, where: Condition): Promise<Row[]> {
        return this.#snapshot.rows(table, { where });
    }

    /** Read the first visible rows of each partition after each segment's row, up to a count. */
    async ordered(
        node: Node,
        segments: readonly Segment[],
        count: number,
        relations: RelationView | undefined,
    ): Promise<(readonly Row[])[]> {
        // read fresh partitions of a key path together in ranked batches
        const isRelated = relations !== undefined;
        const read = (segment: Segment) =>
            Run.#orderedKey(node, segment, count, isRelated, this.#audience);
        const options = await this.#orderedOptions(node, count, relations);
        const fresh = segments.filter(
            (segment) =>
                segment.after === undefined &&
                segment.value !== null &&
                !this.#cache.windows.has(this.position.sequence, read(segment)),
        );
        const path = node.path;
        if (path?.kind === "key" && fresh.length > 1) {
            this.#shareWindows(node, path.column, fresh, options, read);
        }

        // read each partition through the shared reads
        return Promise.all(
            segments.map((segment) =>
                this.#readWindow(read(segment), () =>
                    this.#snapshot.ordered(node.table, {
                        ...options,
                        where: node.condition(segment.value),
                        ...(segment.after === undefined ? {} : { after: segment.after }),
                    }),
                ),
            ),
        );
    }

    /** Read a window through the shared reads, reading it again once its decisions expired. */
    async #readWindow(key: string, read: () => Promise<readonly Row[]>): Promise<readonly Row[]> {
        // share the window with the moment its decisions expire
        const sequence = this.position.sequence;
        const share = () =>
            this.#cache.windows.take(sequence, key, async () => ({
                rows: await read(),
                until: await this.#audience.until(),
            }));
        const window = await share();

        // read an expired window again
        if (window.until === undefined || window.until > this.#cache.clock.now()) {
            return window.rows;
        }
        this.#cache.windows.forget(sequence, key);

        return (await share()).rows;
    }

    /** Share ranked reads of fresh partitions of a key path in batches. */
    #shareWindows(
        node: Node,
        column: string,
        fresh: readonly Segment[],
        options: Omit<WindowRead, "where">,
        read: (segment: Segment) => string,
    ): void {
        for (let start = 0; start < fresh.length; start += BATCH_VALUES) {
            // read one batch of partitions in one ranked read
            const batch = fresh.slice(start, start + BATCH_VALUES);
            const windows = this.#snapshot.windows(node.table, {
                ...options,
                where: node.condition(),
                partition: { column, values: batch.map((segment) => segment.value) },
            });

            // share each partition's window
            for (const [index, segment] of batch.entries()) {
                // handle each shared failure
                const shared = this.#cache.windows.take(
                    this.position.sequence,
                    read(segment),
                    async () => {
                        const window = (await windows)[index];
                        if (window === undefined) {
                            throw new RangeError("a ranked read is missing one of its windows");
                        }

                        return { rows: window, until: await this.#audience.until() };
                    },
                );
                shared.catch(() => undefined);
            }
        }
    }

    /** Measure a node's groups among the sure rows within a condition, but the delta's. */
    async measure(
        node: Node,
        within: Condition,
        reading: TallyReading,
        delta: SQL | undefined,
    ): Promise<{ readonly sequence: number; readonly tallies: Tally[] }> {
        // select the rows that need no decision outside the delta, a null match inside it
        const { selection, some, all, visibility } = await this.#selected(node, within);
        const unchanged = delta === undefined ? sql`true` : sql`NOT coalesce(${delta}, true)`;
        const selected = and(selection, all === "all" ? some : all, unchanged);

        return Tally.measure(this.database, node, selected, reading, visibility);
    }

    /** Measure an aggregate once per selection, and copy the tallies. */
    async tallied(
        node: Node,
        within: Condition,
        reading: TallyReading,
        only: Readonly<Record<string, Scalar>> | undefined,
        measure: () => Promise<Map<string, Tally>>,
    ): Promise<Map<string, Tally>> {
        // measure each step by itself
        if (this.changes.length > 0) {
            return await measure();
        }

        // measure the selection once
        const measured = [node.selection, node.aggregate ?? null, within, reading, only ?? null];
        const name = canonicalize(measured);
        const tallies = this.#tallies.get(name) ?? measure();
        this.#tallies.set(name, tallies);

        return new Map([...(await tallies)].map(([group, tally]) => [group, tally.clone(node)]));
    }

    /** Add the delta's rows and the other candidates to their tallies, if any, deciding each. */
    async add(
        tallies: Map<string, Tally>,
        node: Node,
        within: Condition,
        delta: SQL | undefined,
    ): Promise<number | undefined> {
        // select the delta's rows, a null match inside it, and the other candidates
        const { selection, some, all, visibility } = await this.#selected(node, within);
        const open = [
            ...(delta === undefined ? [] : [sql`coalesce(${delta}, true)`]),
            ...(all === "all" ? [] : [sql`(NOT coalesce(${all}, false) AND ${some})`]),
        ];
        if (open.length === 0) {
            return undefined;
        }

        return Tally.add(tallies, this.database, node, and(selection, combine(open, "OR")), {
            visibility,
            decide: this.#decide(node),
        });
    }

    /** Read a node's rows before and after their related rows changed between two sequences. */
    async dependents(node: Node, after: number, upto: number): Promise<Row[]> {
        // list the values of the changed related and join rows
        const rows = new Map<string, Row>();
        for (const relation of node.relations) {
            const path = relation.path;
            const values: (ColumnValue | undefined)[] = [];
            const changed = [
                ...(await this.#changed(relation.table, after, upto)),
                ...(await this.dependents(relation, after, upto)),
            ];
            // take a key path's column
            if (path?.kind === "key") {
                values.push(...changed.map((row) => row[path.column]));
            }
            // follow a junction path through its join rows
            else if (path?.kind === "junction") {
                const targets = changed.map((row) => row[path.to.key]);
                const joins = await this.#current(path.table, path.to.column, targets);
                values.push(...joins.map((join) => join[path.from.column]));
                for (const join of await this.#changed(path.table, after, upto)) {
                    values.push(join[path.from.column]);
                }
            }
            // refuse relations of other paths
            else {
                throw new TypeError(`relation '${relation.name}' has no key or junction path`);
            }

            // read the node's rows with each value then and now
            const column = relation.link().parentColumn;
            const present = Run.#presentValues(values);
            const read = await this.lookup(
                node.table,
                present.map((value) => ({ [column]: value })),
            );
            for (const row of [
                ...read.flat(),
                ...(await this.#current(node.table, column, present)),
            ]) {
                rows.set(node.keyName(row), row);
            }
        }

        return [...rows.values()];
    }

    /** Read the rows of a table changed between two sequences, as they were and are. */
    async #changed(table: Table, after: number, upto: number): Promise<Row[]> {
        // take each changed row's image
        const images = await this.#snapshot.images(table, after, upto);
        const rows = [...images.values()].filter((image): image is Row => image !== null);
        const keys = [...images.keys()].map((name) => Key.parse(table, name));

        // read the current rows by a single-column key in batches, or by every key in one statement
        const [column, ...rest] = table[TABLE].key;
        if (column !== undefined && rest.length === 0) {
            rows.push(
                ...(await this.#current(
                    table,
                    column,
                    keys.map((key) => key[column]),
                )),
            );
        } else {
            rows.push(...(await this.database.get(table, keys)));
        }

        return rows;
    }

    /** Read a table's current rows whose column has one of some values. */
    async #current(
        table: Table,
        column: string,
        values: readonly (ColumnValue | undefined)[],
    ): Promise<Row[]> {
        // match the distinct present values in their JSON form
        const definition = table[TABLE].column(column).definition;
        const present = [
            ...new Set(
                Run.#presentValues(values).map((value) =>
                    Run.#scalar(definition.toJson(value), column),
                ),
            ),
        ];
        const rows: Row[] = [];
        for (let start = 0; start < present.length; start += BATCH_VALUES) {
            const matches = { [column]: { in: present.slice(start, start + BATCH_VALUES) } };
            rows.push(
                ...(await this.database
                    .select()
                    .from(table)
                    .where(Condition.render(matches, table))),
            );
        }

        return rows;
    }

    /** Write a row's values in some columns in JSON form, absent when one is missing. */
    static #tuple(table: Table, columns: readonly string[], row: Row): Tuple | undefined {
        const tuple: Tuple = [];
        for (const column of columns) {
            const value = row[column];
            if (value === null || value === undefined) {
                return undefined;
            }
            tuple.push(Run.#scalar(table[TABLE].column(column).definition.toJson(value), column));
        }

        return tuple;
    }

    /** Require a column's JSON form to be a present scalar, as keys and joins are. */
    static #scalar(json: unknown, column: string): Exclude<Scalar, null> {
        if (typeof json !== "string" && typeof json !== "number" && typeof json !== "boolean") {
            throw new TypeError(`${column} has no scalar value`);
        }

        return json;
    }

    /** Filter the present values. */
    static #presentValues(
        values: readonly (ColumnValue | undefined)[],
    ): Exclude<ColumnValue, null>[] {
        return values.filter(
            (value): value is Exclude<ColumnValue, null> => value !== null && value !== undefined,
        );
    }

    /** Build the key of one partition's shared ordered read, with or without related values. */
    static #orderedKey(
        node: Node,
        segment: Segment,
        count: number,
        isRelated: boolean,
        audience: Audience,
    ): string {
        const after = segment.after === undefined ? "" : Key.name(node.table, segment.after);
        const values = isRelated ? "related" : "row";

        return `ordered:${values}:${node.selection}:${node.partition(segment.value)}:${after}:${count}:${audience.key}`;
    }

    /** Build the options every ordered read of a node's partitions shares. */
    async #orderedOptions(
        node: Node,
        count: number,
        relations: RelationView | undefined,
    ): Promise<Omit<WindowRead, "where">> {
        // read the candidates, every row of a past moment as access now selects others
        const { table, permission, scopes } = node;
        const candidates = this.#isPast
            ? "all"
            : await this.candidates(table, "some", permission, scopes);

        // read their related rows exactly as the audience shows them, each candidate decided
        const namespace =
            relations === undefined
                ? node.rowNamespace()
                : node.namespace(await Visibility.of(node, this));

        return {
            orderBy: node.orderBy,
            namespace,
            limit: count,
            visible: {
                ...(candidates === "all" ? {} : { candidates }),
                ...(this.#isPast
                    ? {}
                    : {
                          delta: (_after: number, upto: number) =>
                              this.#deltaThrough(node.table, upto),
                      }),
                decide: this.#decide(node),
            },
            ...(relations === undefined ? {} : { relations }),
        };
    }

    /** Match a table's rows whose visibility changed from the position through a sequence. */
    #deltaThrough(table: Table, upto: number): Promise<SQL | undefined> {
        // share the delta among the run's ordered reads
        const known = this.#deltas.get(table);
        if (known?.upto === upto) {
            return known.condition;
        }

        // read the changes deciding the table, storing the latest head's delta alone
        const condition = this.#readDelta(table, upto);
        if (known === undefined || known.upto < upto) {
            this.#deltas.set(table, { upto, condition });
        }

        return condition;
    }

    /** Read the changes deciding a table's rows through a sequence, and match those rows. */
    async #readDelta(table: Table, upto: number): Promise<SQL | undefined> {
        // skip a table that no change decides
        const watches = this.#audience.watches(new Set([table]));
        if (watches.length === 0) {
            return undefined;
        }

        // read the changes of the tables deciding this one
        const after = this.position.sequence;
        const tables = [...new Set(watches.map((watch) => watch.table))];
        const changes = await this.database.log.range({ tables, after }, upto);

        return this.delta(table, changes, after, upto);
    }

    /** Match a table's rows whose visibility some changes alter. */
    async delta(
        table: Table,
        changes: readonly Change[],
        after: number,
        upto: number,
    ): Promise<SQL | undefined> {
        // take the changes the audience watches for this table
        const audience = this.#audience;
        const watches = audience.watches(new Set([table]));
        const watched = changes.filter((change) => Watch.matches(watches, change));

        // match every row on a changed decision
        const { all, rows } = await audience.invalidates(watched);
        if (all.length > 0) {
            return sql`true`;
        }

        // match the rows the changes alter at both sequences
        const snapshots = [after, upto].map((sequence) =>
            this.#cache.at({ ...this.position, sequence }),
        );
        const condition = rows === undefined ? undefined : (await rows(snapshots)).get(table);

        return condition === undefined ? undefined : Condition.render(condition, table);
    }

    /** Decide a node's rows as of the run, answering the positions of the visible ones. */
    #decide(node: Node): (rows: readonly Row[]) => Promise<ReadonlySet<number>> {
        return async (rows) => {
            const seen = new Set(await this.seen(node.table, rows, node.permission));

            return new Set(rows.flatMap((row, position) => (seen.has(row) ? [position] : [])));
        };
    }

    /** Select a node's rows within a condition, and the candidates the audience lists. */
    async #selected(
        node: Node,
        within: Condition,
    ): Promise<{
        readonly selection: SQL;
        readonly some: SQL;
        readonly all: "all" | SQL;
        readonly visibility: Visibility;
    }> {
        // select the related rows exactly as the audience shows them
        const { table, permission, scopes } = node;
        const candidates = await this.candidates(table, "some", permission, scopes);
        const some = candidates === "all" ? sql`true` : candidates;
        const all = await this.candidates(table, "all", permission, scopes);
        const visibility = await Visibility.of(node, this);
        const selection = Predicate.render(
            node.resolve({ AND: [node.condition(), within] }),
            node.bind(visibility),
        );

        return { selection, some, all, visibility };
    }
}

/** The rows of a table whose visibility changed from a run's position through a head. */
interface Delta {
    /** The head's sequence. */
    readonly upto: number;
    /** The condition matching the rows, undefined for none. */
    readonly condition: Promise<SQL | undefined>;
}

/** What a run has one pipeline do. */
export interface Work {
    /** The new partitions, with the value of each. */
    readonly opened: Map<string, ColumnValue>;
    /** The partitions no selected parent row references. */
    readonly closed: Set<string>;
    /** The rows to decide again, by key, null once gone. */
    readonly dirty: Map<string, Row | null>;
}

/** A changed row's first and last image in a run. */
export interface Transition {
    /** The row before the run's first change, null when inserted. */
    readonly before: Row | null;
    /** The row after the run's last change, null when deleted. */
    readonly after: Row | null;
}

/** A row's presence before a run, and its row at the run's position. */
export interface Presence {
    /** The row's table. */
    readonly table: Table;
    /** The row at the position, null until a holder passes it or the sink reads it. */
    row: Row | null;
    /** Whether the subscriber had the row before the run. */
    readonly wasPresent: boolean;
}

/** One partition an ordered read reads. */
export interface Segment {
    /** The parent value keying the partition, null for a root. */
    readonly value: ColumnValue;
    /** The row the read continues after. */
    readonly after?: Row;
}

/** The JSON forms of a row's present values in some columns. */
type Tuple = Exclude<Scalar, null>[];
