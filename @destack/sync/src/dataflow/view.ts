import { found, zip } from "@destack/schema";
import {
    and,
    or,
    sql,
    Key,
    TABLE,
    type Row,
    type ColumnValue,
    type SQL,
    type Table,
    DatabaseError,
    Condition,
    Predicate,
    type Scalar,
    type LogPosition,
    type Change,
} from "@destack/db";
import type {
    DatabaseConnection,
    Snapshot,
    WindowRead,
    RelationView,
    Rewind,
} from "@destack/db/database";
import type { Node } from "../query/node.ts";
import { type Audience, Watch } from "../feed/audience.ts";
import type { Encoding } from "./sink.ts";
import type { Run } from "./run.ts";
import { Tally, type TallyReading } from "./tally.ts";
import type { Clock } from "@destack/environment";

/** The most values in one batched read, bounded by the parameter budget. */
const BATCH_VALUES = 500;

/** The database as of a log position, with batched reads shared among its readers. */
export class View {
    /** The connection the view reads through, counting the operations of the run it shows. */
    readonly database: DatabaseConnection;
    /** The shared reads and images. */
    readonly #cache: Cache;
    /** The database as of the position. */
    readonly #snapshot: Snapshot;
    /** The position shown. */
    readonly position: LogPosition;

    /** Show a database as of a position. */
    constructor(
        database: DatabaseConnection,
        position: LogPosition,
        cache?: Cache,
        snapshot?: Snapshot,
    ) {
        // read the database, and earlier images through the cache
        this.database = database;
        this.position = position;
        this.#cache = cache ?? new ViewCache(database);
        this.#snapshot =
            snapshot ??
            database.log.at(position, (table, after, upto) =>
                this.#cache.images(table, after, upto, database),
            );
    }

    /** Show a database as its open transaction reads it now. */
    static async latest(database: DatabaseConnection): Promise<View> {
        return new View(database, await database.log.position(), undefined, database.snapshot());
    }

    /** Show a database as a snapshot reads it, or as its open transaction reads it now. */
    static async of(database: DatabaseConnection, snapshot: Snapshot | undefined): Promise<View> {
        return snapshot === undefined
            ? View.latest(database)
            : new View(
                  database,
                  snapshot.position ?? (await database.log.position()),
                  undefined,
                  snapshot,
              );
    }

    /** Read the rows of a table matching each match's values, aligned with the matches. */
    async lookup(table: Table, matches: readonly Row[]): Promise<(readonly Row[])[]> {
        // key each complete match's read
        const [first] = matches;
        if (first === undefined) {
            return [];
        }
        const sequence = this.position.sequence;
        const columns = Object.keys(first);
        const named = matches.map((match) => {
            const tuple = View.#tuple(table, columns, match);

            return tuple === undefined
                ? undefined
                : { key: View.#rowsKey(table, columns, tuple), tuple };
        });

        // read the unread matches a batch at a time
        const missing = new Map<string, Tuple>();
        for (const entry of named) {
            if (entry !== undefined && !this.#cache.rows.has(sequence, entry.key)) {
                missing.set(entry.key, entry.tuple);
            }
        }
        const entries = [...missing];
        for (let start = 0; start < entries.length; start += BATCH_VALUES) {
            const batch = entries.slice(start, start + BATCH_VALUES);
            const grouped = this.#read(
                table,
                columns,
                batch.map(([, tuple]) => tuple),
            ).then((rows) => {
                const byKey = new Map<string, Row[]>(batch.map(([key]) => [key, []]));
                for (const row of rows) {
                    const tuple = View.#tuple(table, columns, row);
                    if (tuple !== undefined) {
                        byKey.get(View.#rowsKey(table, columns, tuple))?.push(row);
                    }
                }

                return byKey;
            });
            for (const [key] of batch) {
                void this.#cache.rows.share(sequence, key, async () => found(await grouped, key));
            }
        }

        // answer each match from its read
        return Promise.all(
            named.map((entry) =>
                entry === undefined
                    ? Promise.resolve([])
                    : this.#cache.rows.share(sequence, entry.key, () =>
                          this.#read(table, columns, [entry.tuple]),
                      ),
            ),
        );
    }

    /** Read rows of a table by key, aligned with the keys. */
    async keyed(table: Table, keys: readonly Row[]): Promise<(Row | null)[]> {
        // read a single-column key as a lookup
        const [column, ...rest] = table[TABLE].key;
        if (column !== undefined && rest.length === 0) {
            const read = await this.lookup(
                table,
                keys.map((key) => ({ [column]: Key.value(table, key, column) })),
            );

            return read.map(([row = null]) => row);
        }

        // read compound keys one at a time
        return Promise.all(
            keys.map((key) =>
                this.#cache.row.share(
                    this.position.sequence,
                    `row:${Key.name(table, key)}`,
                    async () =>
                        (await this.#snapshot
                            .read(table)
                            .findFirst({ where: Key.where(table, key) })) ?? null,
                ),
            ),
        );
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
        audience: Audience,
        run: Run,
        relations: RelationView | undefined,
    ): Promise<(readonly Row[])[]> {
        // read fresh partitions of a key path together in ranked batches
        const read = (segment: Segment) => View.#orderedKey(node, segment, count, audience);
        const options = await View.#orderedOptions(node, count, audience, run, relations);
        const fresh = segments.filter(
            (segment) =>
                segment.after === undefined &&
                segment.value !== null &&
                !this.#cache.windows.has(this.position.sequence, read(segment)),
        );
        const path = node.path;
        if (path?.kind === "key" && fresh.length > 1) {
            this.#shareWindows(node, path.column, fresh, options, audience, read);
        }

        // read each partition through the shared reads
        return Promise.all(
            segments.map((segment) =>
                this.#readWindow(read(segment), audience, () =>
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
    async #readWindow(
        key: string,
        audience: Audience,
        read: () => Promise<readonly Row[]>,
    ): Promise<readonly Row[]> {
        // share the window with the moment its decisions expire
        const sequence = this.position.sequence;
        const share = () =>
            this.#cache.windows.share(sequence, key, async () => ({
                rows: await read(),
                until: await audience.until(),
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
        audience: Audience,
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
                void this.#cache.windows.share(this.position.sequence, read(segment), async () => {
                    const window = (await windows)[index];
                    if (window === undefined) {
                        throw new RangeError("a ranked read is missing one of its windows");
                    }

                    return { rows: window, until: await audience.until() };
                });
            }
        }
    }

    /** Measure an aggregate node's visible groups among a condition's rows, deciding each. */
    async measure(
        node: Node,
        within: Condition,
        audience: Audience,
        reading: TallyReading,
        run: Run,
    ): Promise<{ readonly sequence: number; readonly tallies: Tally[] }> {
        // select the candidates exactly as the audience shows them
        const { selection, candidates, matching } = await View.#selected(node, within, audience);
        const isExact = audience.isExact(node.table, node.permission);

        // count exact candidates in one grouped read, else decide each as of the run like its changes
        return Tally.measure(
            this.database,
            node,
            and(selection, candidates),
            reading,
            matching,
            isExact ? undefined : View.#decide(node, run),
        );
    }

    /** Count the touched rows outside the candidates into their tallies, answering the sequence. */
    async include(
        tallies: Map<string, Tally>,
        node: Node,
        within: Condition,
        audience: Audience,
        touched: SQL,
        run: Run,
    ): Promise<number> {
        // select the touched rows the candidates miss, a null match missing too
        const { selection, candidates, matching } = await View.#selected(node, within, audience);
        const missed = sql`NOT coalesce(${candidates}, false)`;

        // decide each as of the run like its changes
        return Tally.include(tallies, this.database, node, and(selection, touched, missed), {
            visibility: matching,
            decide: View.#decide(node, run),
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
            const present = View.#presentValues(values);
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

    /** Read a table's rows whose columns have one of some tuples. */
    #read(table: Table, columns: readonly string[], tuples: readonly Tuple[]): Promise<Row[]> {
        // read text columns through their prepared statement
        const definition = table[TABLE];
        const [single, ...others] = columns;
        if (columns.every((column) => definition.column(column).definition.kind === "text")) {
            return this.#snapshot.select(table, columns, tuples);
        }

        // match other columns in a condition
        return this.#snapshot.rows(table, {
            where:
                single !== undefined && others.length === 0
                    ? {
                          [single]: {
                              in: tuples.flatMap(([value]) => (value === undefined ? [] : [value])),
                          },
                      }
                    : { OR: tuples.map((tuple) => Object.fromEntries(zip(columns, tuple))) },
        });
    }

    /** Read the rows of a table changed between two sequences, as they were and are. */
    async #changed(table: Table, after: number, upto: number): Promise<Row[]> {
        // take each changed row's image
        const images = await this.#cache.images(table, after, upto, this.database);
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
                View.#presentValues(values).map((value) =>
                    View.#scalar(definition.toJson(value), column),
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
            tuple.push(View.#scalar(table[TABLE].column(column).definition.toJson(value), column));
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

    /** Key the shared read of a tuple. */
    static #rowsKey(table: Table, columns: readonly string[], tuple: Tuple): string {
        return `rows:${table[TABLE].sqlName}.${columns.join(",")}=${JSON.stringify(tuple)}`;
    }

    /** Build the key of one partition's shared ordered read. */
    static #orderedKey(node: Node, segment: Segment, count: number, audience: Audience): string {
        const after = segment.after === undefined ? "" : Key.name(node.table, segment.after);

        return `ordered:${node.selection}:${node.partition(segment.value)}:${after}:${count}:${audience.key}`;
    }

    /** Build the options every ordered read of a node's partitions shares. */
    static async #orderedOptions(
        node: Node,
        count: number,
        audience: Audience,
        run: Run,
        relations: RelationView | undefined,
    ): Promise<Omit<WindowRead, "where">> {
        // read the candidates, their related rows exactly as the audience shows them, each candidate decided
        const candidates = await audience.candidates(node.table, node.permission);
        const matching = await View.#readable(node, audience);
        const view = run.view;

        return {
            orderBy: node.orderBy,
            namespace: node.namespace(matching),
            limit: count,
            visible: {
                candidates,
                touched: async (after, upto) =>
                    view.touched(
                        node.table,
                        audience,
                        await view.#watched(audience, after, upto),
                        after,
                        upto,
                    ),
                decide: View.#decide(node, run),
            },
            ...(relations === undefined ? {} : { relations }),
        };
    }

    /** Read the changes of the tables an audience watches between two sequences. */
    async #watched(audience: Audience, after: number, upto: number): Promise<Change[]> {
        const tables = [...new Set(audience.watches.map((watch) => watch.table))];

        return tables.length === 0 ? [] : this.database.log.range({ tables, after }, upto);
    }

    /** Match a table's rows whose visibility some changes between two sequences alter. */
    async touched(
        table: Table,
        audience: Audience,
        changes: readonly Change[],
        after: number,
        upto: number,
    ): Promise<SQL | undefined> {
        // take the changes the audience watches
        const watched = changes.filter((change) => Watch.matches(audience.watches, change));

        // collect the rows each change alters at both sequences
        const positions = [after, upto].map((sequence) => ({ ...this.position, sequence }));
        const touched: SQL[] = [];
        for (const change of watched) {
            // match every row on a changed decision
            if (await audience.redecides(change)) {
                return sql`true`;
            }

            // match the rows the change alters
            const read = await audience.rows(change);
            const condition = read === undefined ? undefined : (await read(positions)).get(table);
            if (condition !== undefined) {
                touched.push(Condition.render(condition, table));
            }
        }
        const [first, ...rest] = touched;

        return first === undefined ? undefined : or(first, ...rest);
    }

    /** Decide a node's rows as of a run, answering the positions of the visible ones. */
    static #decide(node: Node, run: Run): (rows: readonly Row[]) => Promise<ReadonlySet<number>> {
        return async (rows) => {
            const seen = new Set(await run.seen(node.table, rows, node.permission));

            return new Set(rows.flatMap((row, position) => (seen.has(row) ? [position] : [])));
        };
    }

    /** Select a node's rows within a condition, and the candidates the audience lists. */
    static async #selected(
        node: Node,
        within: Condition,
        audience: Audience,
    ): Promise<{
        readonly selection: SQL;
        readonly candidates: SQL;
        readonly matching: (table: Table) => SQL;
    }> {
        // select the related rows exactly as the audience shows them
        const candidates = await audience.candidates(node.table, node.permission);
        const matching = await View.#readable(node, audience);
        const selection = Predicate.render(
            node.resolve({ AND: [node.condition(), within] }),
            node.bind(matching),
        );

        return { selection, candidates, matching };
    }

    /** Match the related rows a node's relations read, exactly as an audience shows them. */
    static async #readable(node: Node, audience: Audience): Promise<(table: Table) => SQL> {
        // read each related and join table's rows the audience shows, through every relation below the node
        const tables = new Set<Table>();
        const pending = [...node.relations];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            tables.add(next.table);
            if (next.path?.kind === "junction") {
                tables.add(next.path.table);
            }
            pending.push(...next.relations);
        }
        const readable = new Map(
            await Promise.all(
                [...tables].map(async (table) => [table, await audience.readable(table)] as const),
            ),
        );

        // refuse a table no relation of the node reads, which the reads above never decided
        return (table) => {
            const matched = readable.get(table);
            if (matched === undefined) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `table '${table[TABLE].name}' is invalid: empty audience for this query's relations`,
                );
            }

            return matched;
        };
    }
}

/** Values computed once per log sequence and key, stored for a few recent sequences. */
export class Memo<Value> {
    /** The most sequences stored. */
    readonly #sequences: number;
    /** The values by sequence and key. */
    readonly #values: Map<number, Map<string, Value>>;

    /** Store the values of some recent sequences. */
    constructor(sequences: number) {
        // start with empty state
        this.#values = new Map<number, Map<string, Value>>();

        this.#sequences = sequences;
    }

    /** Compute a value once per sequence and key, forgetting a failed read. */
    share(sequence: number, key: string, compute: () => Value): Value {
        // reuse the value of the same sequence and key
        let values = this.#values.get(sequence);
        const known = values?.get(key);
        if (known !== undefined) {
            return known;
        }

        // start the sequence's values and drop the oldest beyond the stored number
        if (values === undefined) {
            values = new Map<string, Value>();
            this.#values.set(sequence, values);
            if (this.#values.size > this.#sequences) {
                this.#values.delete(Math.min(...this.#values.keys()));
            }
        }

        // compute and forget a failed read
        const value = compute();
        values.set(key, value);
        if (value instanceof Promise) {
            const shared = values;
            value.catch(() => {
                if (shared.get(key) === value) {
                    shared.delete(key);
                }
            });
        }

        return value;
    }

    /** Forget the value of a sequence and key. */
    forget(sequence: number, key: string): void {
        this.#values.get(sequence)?.delete(key);
    }

    /** Decide whether a value for a sequence and key is shared. */
    has(sequence: number, key: string): boolean {
        return this.#values.get(sequence)?.has(key) === true;
    }

    /** Forget every value. */
    clear(): void {
        this.#values.clear();
    }
}

/** The shared reads and row images of views. */
export interface Cache {
    /** The shared reads of rows by lookup. */
    readonly rows: Memo<Promise<readonly Row[]>>;
    /** The shared ordered windows, with the moment their decisions expire. */
    readonly windows: Memo<Promise<Window>>;
    /** The clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared reads of single rows by compound key. */
    readonly row: Memo<Promise<Row | null>>;
    /** The shared encodings of selected rows. */
    readonly encodings: Memo<Encoding>;
    /** Read a table's row images before their first change between two sequences, by key. */
    readonly images: (
        table: Table,
        after: number,
        upto: number,
        reader: DatabaseConnection,
    ) => Promise<ReadonlyMap<string, Row | null>>;
}

/** One partition's ordered rows as an audience decided them, until a moment. */
export interface Window {
    /** The rows. */
    readonly rows: readonly Row[];
    /** The time the audience's decisions change by themselves, absent if never. */
    readonly until: number | undefined;
}

/** One partition an ordered read reads. */
export interface Segment {
    /** The parent value keying the partition, null for a root. */
    readonly value: ColumnValue;
    /** The row the read continues after. */
    readonly after?: Row;
}

/** A view's shared reads, with images from the log. */
class ViewCache implements Cache {
    /** The shared reads of rows. */
    readonly rows: Memo<Promise<readonly Row[]>>;
    /** The shared ordered windows. */
    readonly windows: Memo<Promise<Window>>;
    /** The database's clock deciding when windows expire. */
    readonly clock: Clock;
    /** The shared reads of single rows. */
    readonly row: Memo<Promise<Row | null>>;
    /** The shared encodings. */
    readonly encodings: Memo<Encoding>;
    /** The images of the log's changes, read once. */
    readonly #rewind: Rewind;

    /** Create the memory of a database's views. */
    constructor(database: DatabaseConnection) {
        // start with empty state
        this.rows = new Memo<Promise<readonly Row[]>>(1);
        this.windows = new Memo<Promise<Window>>(1);
        this.clock = database.state.clock;
        this.row = new Memo<Promise<Row | null>>(1);
        this.encodings = new Memo<Encoding>(1);

        // read images through the log
        this.#rewind = database.log.rewind();
    }

    /** Read images from the log. */
    images(table: Table, after: number, upto: number): Promise<ReadonlyMap<string, Row | null>> {
        return this.#rewind(table, after, upto);
    }
}

/** The JSON forms of a row's present values in some columns. */
type Tuple = Exclude<Scalar, null>[];
