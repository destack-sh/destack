import { nth, present, type schema } from "@destack/schema";
import type { Search } from "../search/search.ts";
import { and, inArray, or, sql, type SQL } from "../sql/index.ts";
import { PreparedQuery } from "../query/prepared.ts";
import { Projection } from "../query/selection.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { Condition, type OpenCondition, Scalar } from "../query/condition.ts";
import { JsonKey } from "../query/json.ts";
import { Predicate, type Match } from "../query/predicate.ts";
import { Key } from "../query/key.ts";
import { Change } from "./change.ts";
import { Order, type OrderBy, type OrderRange } from "../query/order.ts";
import { Namespace, type Extras } from "../query/namespace.ts";
import { Expression, type RelationReader } from "../expression/expression.ts";
import type { Cache } from "@destack/environment";
import { TABLE, Table, type RowImage } from "../table/table.ts";
import {
    latestOf,
    LogColumn,
    selectBesideHead,
    selectHead,
    selectWithHead,
    splitHead,
    splitWithHead,
    type LogPosition,
} from "./position.ts";
import type { Row } from "../table/row.ts";
import type { ReadSet, RowChange } from "./commit.ts";
import type { IdentityMap } from "./identity.ts";
import type { Log } from "./log.ts";
import type { QueryOptions } from "../query/option.ts";
import { RelationalQueryBuilder } from "./query.ts";
import { Column, type ColumnValue } from "../table/column.ts";
import {
    elementValue,
    jsonElements,
    jsonOf,
    rowsWithImages,
    Statement,
} from "../query/statement.ts";
import { DatabaseError } from "../error/error.ts";
import type { Dialect } from "../dialect/dialect.ts";

/** The name of a ranked read's rank column. */
const RANK = "destack_rank";

/** The head columns a tuple read selects before each row's columns. */
const HEAD_COLUMNS = ["epoch", "logged", "logStart"] as const;

/** Empty set of concealed columns reused by plain snapshot decodes. */
const EMPTY_CONCEALED: ReadonlySet<string> = new Set();

/** A read of the first matching rows in an order. */
export interface WindowRead<Read = Row> extends QueryOptions<Read> {
    /** The condition the rows meet. */
    readonly where: Condition<Read>;
    /** How the rows sort, completed by the primary key. */
    readonly orderBy: OrderBy<Read>;
    /** The most rows of each window. */
    readonly limit: number;
    /** Which rows the read shows beyond the condition. */
    readonly visible?: Visibility;
    /** The computed values and relations the condition and order read. */
    readonly namespace?: Namespace;
    /** How the read follows the table's relations in memory. */
    readonly relations?: RelationView;
}

/** The partitions of a windowed read: the rows whose column has each of some values. */
export interface Partition {
    /** The column, by property. */
    readonly column: string;
    /** The values, each for one partition. */
    readonly values: readonly ColumnValue[];
}

/** A layer of rows over a database's, such as a transaction's writes or a branch's. */
export interface Overlay {
    /** Read the layer's rows of a table by key name: a row, or null for a removed one. */
    readonly rows: (table: Table) => Promise<ReadonlyMap<string, Row | null>>;
    /** List the layer's changes of a table: each row's image under the layer and in it. */
    readonly changes: (table: Table) => Promise<readonly RowChange[]>;
}

/** Which rows an ordered read shows beyond a condition: candidates in SQL, each decided after. */
export interface Visibility {
    /** Match the rows that may be visible, a superset of them, absent to read every row. */
    readonly candidates?: SQL;
    /** Match the rows whose visibility changed between two sequences, undefined for none. */
    readonly delta?: (after: number, upto: number) => Promise<SQL | undefined>;
    /** Decide which of some rows are visible, by position. */
    readonly decide: (rows: readonly Row[]) => Promise<ReadonlySet<number>>;
}

/** How a snapshot follows a table's relations in memory. */
export interface RelationView {
    /** Decide whether a related row met a condition, as of the position. */
    readonly decide: (via: string, where: Condition, row: Row) => Promise<boolean>;
    /** Read the keys of rows with related rows that changed between two sequences. */
    readonly delta: (after: number, upto: number) => Promise<readonly Row[]>;
    /** Resolve a row's lookups, as of the position. */
    readonly resolve: (row: Row) => Promise<RelationReader>;
}

/** The most tuples of one read, bounded by the parameter budget. */
const BATCH_TUPLES = 500;

/** The database's logged columns as they were at a log position. */
export class Snapshot {
    /** The database read. */
    readonly database: DatabaseConnection;
    /** The position, absent for the live database. */
    readonly position: LogPosition | undefined;
    /** The source of earlier row images. */
    readonly #images: Log["images"];
    /** The rows a layer puts over the database's, such as a branch's, absent for none. */
    readonly #overlay: Overlay | undefined;
    /** The record of the snapshot's reads, checked at a mutation's commit, if any. */
    readonly #reads: ReadSet | undefined;
    /** The committed rows a committing transaction read by key, absent outside one. */
    readonly #committed: IdentityMap | undefined;
    /** The rows of lookups at positions, shared by snapshots, absent for one that stores none. */
    readonly #cache: Cache<readonly Row[]> | undefined;
    /** The rows changed related rows touched, read once per relations, table and sequence. */
    readonly #deltas = new WeakMap<RelationView, Map<string, Promise<Map<string, Row | null>>>>();

    /** Show a database as of a position, under an overlay when one is given. */
    constructor(
        database: DatabaseConnection,
        position: LogPosition | undefined,
        images?: Log["images"],
        rows?: Cache<readonly Row[]>,
        overlay?: Overlay,
        reads?: ReadSet,
        committed?: IdentityMap,
    ) {
        // store the database, the position, the earlier and overlaid reads, the read recorder and the committed rows
        this.database = database;
        this.position = position;
        this.#images = images ?? database.log.memoize();
        this.#overlay = overlay;
        this.#reads = reads;
        this.#committed = committed;
        this.#cache = rows;
    }

    /** Read a table's row images before their first change between two sequences, by key. */
    images(table: Table, after: number, upto: number): Promise<ReadonlyMap<string, Row | null>> {
        return this.#images(table, after, upto);
    }

    /** The record of the snapshot's reads, absent for a view that records none. */
    get reads(): ReadSet | undefined {
        return this.#reads;
    }

    /** Whether reads go to the live database: no position, no overlay and no recording. */
    get isLive(): boolean {
        return (
            this.position === undefined && this.#overlay === undefined && this.#reads === undefined
        );
    }

    /** Read stable commit versions for tables when this view reads live committed state. */
    cacheVersions(tables: readonly string[]): readonly number[] | undefined {
        return this.isLive ? this.database.cacheVersions(tables) : undefined;
    }

    /** The position its committing transaction started at, absent outside one. */
    get base(): LogPosition | undefined {
        return this.#committed?.base ?? undefined;
    }

    /** Whether no write changes what the snapshot reads: a position and no overlay. */
    get #isFixed(): boolean {
        return this.position !== undefined && this.#overlay === undefined;
    }

    /** Whether reads see the live database's rows as they are now: no position and no overlay. */
    get isCurrent(): boolean {
        return this.position === undefined && this.#overlay === undefined;
    }

    /**
     * Read rows by a statement that reads whole tables as the snapshot has them.
     *
     * The statement reads each table through `source`: the table itself, or its rows with the
     *  changed ones in their place.
     * The rows come in any order.
     */
    async query<Parsed>(
        build: (source: (table: Table) => SQL) => Promise<SQL>,
        shape: schema.Schema<Parsed>,
    ): Promise<Parsed[]> {
        // read the live tables under the overlay
        const { position, database } = this;
        if (position === undefined) {
            const { statement } = await this.#over(build);

            return await database.execute(statement, shape);
        }

        // read with the images since the position, again from the head a read finds later
        let { sequence } = position;
        for (;;) {
            const { statement, tables } = await this.#over(build, sequence);
            const read = await database.all(selectWithHead(statement, database.dialect));
            const { epoch, sequence: latest, rows } = splitWithHead(read);
            const head = this.#require(epoch, latest);

            // take the rows once no commit since changed a table they are from
            if (await this.#isUnchanged(tables, sequence, head)) {
                return rows.map((row) => shape.parse(row));
            }
            sequence = head;
        }
    }

    /** Report whether no commit between two sequences changed some tables. */
    async #isUnchanged(tables: readonly Table[], after: number, upto: number): Promise<boolean> {
        const changed = await Promise.all(
            tables.map(async (table) => await this.#images(table, after, upto)),
        );

        return changed.every((images) => images.size === 0);
    }

    /** Build a statement over the tables as the snapshot has them, by a read's sequence. */
    async #over(
        build: (source: (table: Table) => SQL) => Promise<SQL>,
        read?: number,
    ): Promise<{ readonly statement: SQL; readonly tables: readonly Table[] }> {
        // build it over the live tables, noting which it reads
        const tables = new Set<Table>();
        const live = await build((table) => {
            tables.add(table);

            return sql`${table}`;
        });

        // build it again where some have changed rows
        const changed = new Map<Table, SQL>();
        for (const table of tables) {
            const images = await this.#since(table, read);
            if (images.size > 0) {
                changed.set(table, rowsWithImages(table, images));
            }
        }
        const statement =
            changed.size === 0 ? live : await build((table) => changed.get(table) ?? sql`${table}`);

        return { statement, tables: [...tables] };
    }

    /** Report whether some tables' rows are the live database's: no position and none overlaid. */
    async isCurrentIn(tables: readonly Table[]): Promise<boolean> {
        // answer by the position without an overlay
        const overlay = this.#overlay;
        if (this.position !== undefined || overlay === undefined) {
            return this.position === undefined;
        }

        // look for overlaid rows
        const overlaid = await Promise.all(tables.map(async (table) => await overlay.rows(table)));

        return overlaid.every((rows) => rows.size === 0);
    }

    /** Show the same view under an overlay, over a transaction's committed rows. */
    layer(overlay: Overlay, committed: IdentityMap | undefined = this.#committed): Snapshot {
        return new Snapshot(
            this.database,
            this.position,
            this.#images,
            this.#cache,
            overlay,
            this.#reads,
            committed,
        );
    }

    /** Show the same view with some rows added, or in place of the ones with their keys. */
    with(rows: ReadonlyMap<Table, readonly Row[]>): Snapshot {
        const below = this.#overlay;

        return this.layer({
            rows: async (table) => {
                const added = (rows.get(table) ?? []).map(
                    (row) => [Key.name(table, row), row] as const,
                );

                return new Map([...((await below?.rows(table)) ?? []), ...added]);
            },
            changes: async (table) => [
                ...((await below?.changes(table)) ?? []),
                ...(rows.get(table) ?? []).map((after) => ({ table, before: null, after })),
            ],
        });
    }

    /** Show the same view, recording the SQL names of the tables its reads touch. */
    tracking(tables: Set<string>): Snapshot {
        return new Snapshot(
            this.database.recording(tables),
            this.position,
            this.#images,
            this.#cache,
            this.#overlay,
            this.#reads,
            this.#committed,
        );
    }

    /** Find an overlaid change that touches some reads, none when the overlay leaves them alone. */
    async touched(reads: ReadSet): Promise<RowChange | undefined> {
        // compare each read table's overlaid changes
        const overlay = this.#overlay;
        if (overlay === undefined) {
            return undefined;
        }
        for (const table of reads.tables) {
            const changes = await overlay.changes(table);
            const touched = changes.find((change) => reads.touches(change));
            if (touched !== undefined) {
                return touched;
            }
        }

        return undefined;
    }

    /** Show the same view, recording each read. */
    recording(reads: ReadSet): Snapshot {
        return new Snapshot(
            this.database,
            this.position,
            this.#images,
            this.#cache,
            this.#overlay,
            reads,
            this.#committed,
        );
    }

    /** Read a table's logged images as of the position, recording each read. */
    read<Definition extends Table>(table: Definition): RelationalQueryBuilder<Definition> {
        // write each query on records as one on rows
        const definition = table[TABLE];

        return new RelationalQueryBuilder(
            table,
            (query) => this.rows(table, definition.query(query)),
            (key) => this.row(table, key),
            (where) => this.exists(table, definition.condition(where)),
        );
    }

    /** Report whether any row of a table meets a condition, recording an existence check. */
    async exists(table: Table, where: OpenCondition = {}): Promise<boolean> {
        // record the existence check, then read one matching row without widening the read set
        this.#reads?.exists(table, where);
        const unrecorded =
            this.#reads === undefined
                ? this
                : new Snapshot(
                      this.database,
                      this.position,
                      this.#images,
                      this.#cache,
                      this.#overlay,
                      undefined,
                      this.#committed,
                  );
        const split = Key.split(table, where);
        if (split !== undefined) {
            const row = await unrecorded.row(table, split.key);

            return (
                row !== null &&
                split.rest.every(([property, expected]) => row[property] === expected)
            );
        }

        return (await unrecorded.rows(table, { where, limit: 1 })).length > 0;
    }

    /** Read a table's rows meeting a condition on its columns, ordered and bounded as asked. */
    async rows<Definition extends Table>(
        table: Definition,
        query: QueryOptions = {},
    ): Promise<RowImage<Definition>[]> {
        // read a bounded page through the ordered window
        const { where = {}, orderBy, limit } = query;
        if (limit !== undefined) {
            return this.ordered(table, { where, orderBy: orderBy ?? {}, limit });
        }

        // read every row, sorted when an order is asked
        const rows = await this.#scan(table, where);
        if (orderBy === undefined) {
            return rows;
        }
        const order = Order.complete(Order.of(orderBy), table);

        return rows.toSorted((left, right) => Order.compare(order, table, left, right));
    }

    /** Read a table's rows matching a condition in no order. */
    async #scan<Definition extends Table>(
        table: Definition,
        where: OpenCondition,
    ): Promise<RowImage<Definition>[]> {
        // record the scan, and answer keys the overlay wrote from the overlay alone
        this.#reads?.images(table, where);
        const keys = Snapshot.#keys(table, where);
        const written =
            keys === undefined ? undefined : await this.#written(table, table[TABLE].key, keys);
        if (written !== undefined) {
            return written;
        }

        // answer the keys of a transaction's view from its overlay and the committed rows it read
        const committed = this.#committed;
        if (keys !== undefined && committed !== undefined) {
            const column = nth(table[TABLE].key, 0);
            const read = await this.#remembered(
                table,
                keys.flat().map((value) => ({ [column]: value })),
                committed,
            );

            return read.filter((row) => row !== null).map((row) => Table.image(table, row));
        }

        // read the current rows and the changed rows' images
        const predicate = Condition.resolve(where, Namespace.fields(table));
        const { rows, sequence } = await this.#readMatching(table, predicate);
        const images = await this.#since(table, sequence);

        // collect unchanged rows and matching images
        const match = Predicate.compile(predicate, table);
        const kept =
            images.size === 0 ? rows : rows.filter((row) => !images.has(Key.name(table, row)));
        for (const image of images.values()) {
            if (image !== null && Predicate.matches(match, image)) {
                kept.push(image);
            }
        }

        return kept.map((row) => Table.image(table, row));
    }

    /** Read a table's rows at the position whose columns have one of some tuples in JSON form. */
    async select<Definition extends Table>(
        table: Definition,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Promise<RowImage<Definition>[]> {
        // read the head and each tuple's rows in one statement, recording each tuple's rows
        if (tuples.length === 0) {
            return [];
        }

        // share each tuple's rows at a position
        if (this.#isFixed) {
            const distinct = new Map(tuples.map((tuple) => [JSON.stringify(tuple), tuple]));
            const rows = await this.lookup(table, columns, [...distinct.values()]);

            return rows.flat().map((row) => Table.image(table, row));
        }

        // answer keys the overlay wrote from the overlay alone
        this.#reads?.match(table, Snapshot.#matching(table, columns, tuples), "image");
        const written = await this.#written(table, columns, tuples);
        if (written !== undefined) {
            return written;
        }

        return await this.#selectRows(table, columns, tuples);
    }

    /** Read a table's rows for each of some tuples, each tuple once for all views of a position. */
    async lookup(
        table: Table,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Promise<(readonly Row[])[]> {
        // record the read, a shared one too
        if (tuples.length > 0) {
            this.#reads?.match(table, Snapshot.#matching(table, columns, tuples), "image");
            this.database.driver.reads?.add(table[TABLE].sqlName);
        }

        // read the tuples that no stored or running read has, once all are known
        const at = [this.position?.epoch, this.position?.sequence];
        const keyOf = (tuple: readonly unknown[]) =>
            JSON.stringify([...at, table[TABLE].sqlName, columns, tuple]);
        const named = new Map(tuples.map((tuple) => [keyOf(tuple), tuple]));
        const missing: (readonly unknown[])[] = [];
        const reading = Promise.resolve().then(async () => {
            const batches = Array.from(
                { length: Math.ceil(missing.length / BATCH_TUPLES) },
                (_, index) => missing.slice(index * BATCH_TUPLES, (index + 1) * BATCH_TUPLES),
            );
            const rows = await Promise.all(
                batches.map((batch) => this.#selectRows(table, columns, batch)),
            );

            return Map.groupBy(rows.flat(), (row: Row) =>
                keyOf(columns.map((column) => jsonOf(table, column, row))),
            );
        });

        // share each tuple's rows where no write changes them
        const cache = this.#isFixed ? this.#cache : undefined;
        const read = async (key: string, tuple: readonly unknown[]): Promise<readonly Row[]> => {
            missing.push(tuple);

            return (await reading).get(key) ?? [];
        };
        const found = new Map(
            await Promise.all(
                [...named].map(
                    async ([key, tuple]) =>
                        [
                            key,
                            await (cache?.load(key, () => read(key, tuple)) ?? read(key, tuple)),
                        ] as const,
                ),
            ),
        );

        return tuples.map((tuple) => present(found.get(keyOf(tuple)), "the rows of a tuple"));
    }

    /** Match a table's rows whose columns have one of some tuples in JSON form. */
    static #matching(
        table: Table,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Predicate {
        return Condition.any(
            tuples.map((tuple) =>
                Condition.equal(
                    Object.fromEntries(
                        columns.map((column, index) => [column, Scalar.parse(tuple[index])]),
                    ),
                ),
            ),
            table,
        );
    }

    /** Read the rows of some tuples from the database. */
    async #selectRows<Definition extends Table>(
        table: Definition,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Promise<RowImage<Definition>[]> {
        // read text columns by one prepared statement, others by a condition
        const isText = columns.every(
            (column) => table[TABLE].column(column).definition.kind === "text",
        );
        const { rows, sequence } = isText
            ? await this.#readTuples(table, columns, tuples)
            : await this.#readMatching(table, Snapshot.#matching(table, columns, tuples));
        const images = await this.#since(table, sequence);

        // collect unchanged rows and matching images
        if (images.size === 0) {
            return rows.map((row) => Table.image(table, row));
        }
        const wanted = new Set(tuples.map((tuple) => JSON.stringify(tuple)));
        const match = (row: Row) =>
            wanted.has(JSON.stringify(columns.map((column) => jsonOf(table, column, row))));
        const kept = rows.filter((row) => !images.has(Key.name(table, row)));
        for (const image of images.values()) {
            if (image !== null && match(image)) {
                kept.push(image);
            }
        }

        return kept.map((row) => Table.image(table, row));
    }

    /** Read the current rows whose text columns have one of some tuples, with the log's head. */
    async #readTuples(
        table: Table,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // skip the head join while the head is unchanged
        const isPositioned = this.position !== undefined;
        const dialect = this.database.dialect;
        const selected = Object.entries(table[TABLE].logged);
        const bindings = { tuples: JSON.stringify(tuples) };
        const plain = await this.#readPlain(() =>
            tupleRead(table, columns, dialect, false).values(this.database, bindings),
        );
        const read =
            plain?.value ??
            (await tupleRead(table, columns, dialect, isPositioned).values(
                this.database,
                bindings,
            ));
        const isHeaded = plain === undefined && isPositioned;
        const offset = isHeaded ? HEAD_COLUMNS.length : 0;
        const [epoch, latest, logStart] = read[0] ?? [];
        const sequence =
            plain?.sequence ??
            (isHeaded
                ? this.#require(
                      LogColumn.text(epoch),
                      latestOf(LogColumn.nullableInteger(latest), LogColumn.integer(logStart)),
                  )
                : undefined);

        // decode the rows
        const key = offset + selected.findIndex(([property]) => property === table[TABLE].key[0]);
        const rows = read
            .filter((values) => values[key] !== null)
            .map((values) => decodeValues(selected, values.slice(offset), dialect));

        return { rows, sequence };
    }

    /** List the key tuples of a condition on a one-column text key alone, else absent. */
    static #keys(table: Table, where: Condition<Row>): string[][] | undefined {
        // take a key equal to a text, or in a list of texts
        const { key } = table[TABLE];
        const entries = Object.entries(where);
        const [entry] = entries;
        if (
            key.length !== 1 ||
            entries.length !== 1 ||
            entry === undefined ||
            entry[0] !== key[0]
        ) {
            return undefined;
        }
        const [, value] = entry;
        const isList =
            typeof value === "object" &&
            value !== null &&
            Object.keys(value).length === 1 &&
            "in" in value;
        const listed = typeof value === "string" ? [value] : isList ? value["in"] : undefined;

        return Array.isArray(listed) && listed.every((each) => typeof each === "string")
            ? listed.map((each) => [each])
            : undefined;
    }

    /** Find the overlay's live rows for every key tuple, absent when one needs the database. */
    async #written<Definition extends Table>(
        table: Definition,
        columns: readonly string[],
        tuples: readonly (readonly unknown[])[],
    ): Promise<RowImage<Definition>[] | undefined> {
        // skip a positioned view, one without an overlay, and a read by other columns than the key
        const { key } = table[TABLE];
        const isKeyed =
            columns.length === key.length && key.every((name) => columns.includes(name));
        if (this.position !== undefined || this.#overlay === undefined || !isKeyed) {
            return undefined;
        }

        // take each tuple's written row, needing the database for a tuple the overlay lacks
        const byTuple = new Map<string, Row>();
        for (const row of (await this.#overlay.rows(table)).values()) {
            if (row !== null) {
                byTuple.set(
                    JSON.stringify(columns.map((column) => jsonOf(table, column, row))),
                    row,
                );
            }
        }
        const wanted = new Set(tuples.map((tuple) => JSON.stringify(tuple)));
        const rows = [...wanted].map((tuple) => byTuple.get(tuple));

        return rows.every((row) => row !== undefined)
            ? rows.map((row) => Table.image(table, row))
            : undefined;
    }

    /** Read one row by its key, with optional computed fields, null when absent at the position. */
    async row<Definition extends Table>(
        table: Definition,
        key: Key,
        namespace?: Namespace,
    ): Promise<RowImage<Definition> | null> {
        // record the read, and answer a plain row the overlay wrote from the overlay alone
        this.#reads?.image(table, key);
        const hasExtras = namespace !== undefined && Object.keys(namespace.extras).length > 0;
        const overlaid =
            !hasExtras && this.position === undefined && this.#overlay !== undefined
                ? (await this.#overlay.rows(table)).get(Key.name(table, key))
                : undefined;
        if (overlaid !== undefined) {
            return overlaid === null ? null : Table.image(table, overlaid);
        }

        // answer a plain read of a transaction's view from the committed rows it read
        if (!hasExtras && this.#committed !== undefined) {
            const [remembered] = await this.#remembered(table, [key], this.#committed);

            return remembered === undefined || remembered === null
                ? null
                : Table.image(table, remembered);
        }

        // read the row and its earlier image via cached prepared statement
        const { rows, sequence } = await this.#readKey(
            table,
            key,
            hasExtras ? namespace : undefined,
        );
        const images = await this.#since(table, sequence);
        let row: Row | null | undefined = rows[0];
        if (images.size > 0) {
            const name = Key.name(table, key);
            if (images.has(name)) {
                row = images.get(name);
            }
        }

        return row === undefined || row === null ? null : Table.image(table, row);
    }

    /** Read some keys' rows under the overlay, the committed ones through the identity map. */
    async #remembered(
        table: Table,
        keys: readonly Key[],
        committed: IdentityMap,
    ): Promise<(Row | null)[]> {
        // read the keys the overlay does not write from the identity map
        const overlay = (await this.#overlay?.rows(table)) ?? new Map<string, Row | null>();
        const named = keys.map((key): [string, Key] => [Key.name(table, key), key]);
        const unwritten = named.filter(([name]) => !overlay.has(name));
        const read = await committed.read(
            this.database,
            table,
            unwritten.map(([, key]) => key),
        );
        const rows = new Map(unwritten.map(([name], index) => [name, read[index] ?? null]));

        return named.map(([name]) => {
            const row = overlay.has(name) ? overlay.get(name) : rows.get(name);

            return row === undefined || row === null ? null : table[TABLE].image(row);
        });
    }

    /** Read up to a count of visible matching rows ordered after a row, with computed values. */
    async ordered<Definition extends Table, Extra = {}>(
        table: Definition,
        query: WindowRead<RowImage<NoInfer<Definition>> & Extra> & { readonly after?: Row },
    ): Promise<(RowImage<Definition> & Row)[]> {
        const [rows] = await this.#windows(table, query, undefined);
        if (rows === undefined) {
            throw new RangeError("an ordered read needs exactly one window");
        }

        return rows.map((row) => Table.image(table, row));
    }

    /** Read up to a count of visible rows per partition of a column's values, in order. */
    async windows<Definition extends Table, Extra = {}>(
        table: Definition,
        query: WindowRead<RowImage<NoInfer<Definition>> & Extra> & {
            readonly partition: Partition;
        },
    ): Promise<(RowImage<Definition> & Row)[][]> {
        const windows = await this.#windows(table, query, query.partition);

        return windows.map((window) => window.map((row) => Table.image(table, row)));
    }

    /** Read the first rows of one window, or of each partition's window in ranked rounds. */
    async #windows<Read>(
        table: Table,
        query: WindowRead<Read> & { readonly after?: Row },
        partition: Partition | undefined,
    ): Promise<Row[][]> {
        // record the scan, then read enough current rows to cover every changed row
        this.#reads?.images(table, query.where ?? {});
        const order = Order.complete(Order.of(query.orderBy), table);
        const namespace = query.namespace ?? { extras: {} };
        const predicate = Condition.resolve(query.where, Namespace.fields(table, namespace));
        const relations = query.relations;
        let changed = -1;
        let seen = this.position?.sequence;
        const overlay = (await this.#overlay?.rows(table)) ?? new Map<string, Row | null>();
        const images = new Map(overlay);
        let unsettled = new Map(overlay);
        let rows: Row[] = [];
        let widened: SQL | undefined;
        let isWidened = false;
        while (unsettled.size > changed || isWidened) {
            changed = unsettled.size;
            const read = await this.#readVisible(
                table,
                Snapshot.#widen(query, widened),
                partition,
                order,
                predicate,
                query.limit + changed,
            );
            rows = read.rows;

            // take the rows as they are when live
            const position = this.position;
            const sequence = read.sequence;
            if (position === undefined || seen === undefined || sequence === undefined) {
                break;
            }

            // widen the candidates by the changed rows once the head moved
            const delta = query.visible?.delta;
            isWidened = delta !== undefined && sequence > seen;
            if (isWidened) {
                widened = await delta?.(position.sequence, sequence);
                isWidened = widened !== undefined;
            }

            // extend the images past the earlier read
            unsettled = await this.#extendImages(
                table,
                images,
                relations,
                seen,
                sequence,
                position.sequence,
            );
            seen = Math.max(seen, sequence);
        }

        // overlay the matching visible images
        const kept = await this.#merge(table, rows, unsettled, query, order, predicate);

        // sort each window and take its first rows
        const windows = windowsOf(table, kept, partition);

        return windows.map((window) =>
            window
                .toSorted((left, right) => Order.compare(order, table, left, right))
                .slice(0, query.limit),
        );
    }

    /** Widen a read's candidates by the changed rows. */
    static #widen<Read>(
        query: WindowRead<Read> & { readonly after?: Row },
        widened: SQL | undefined,
    ): WindowRead<Read> & { readonly after?: Row } {
        // keep a read without candidates or changed rows
        const { visible } = query;
        if (visible?.candidates === undefined || widened === undefined) {
            return query;
        }

        return { ...query, visible: { ...visible, candidates: or(visible.candidates, widened) } };
    }

    /** Read the visible current rows of a windowed read up to a limit per window, in batches. */
    async #readVisible<Read>(
        table: Table,
        query: WindowRead<Read> & { readonly after?: Row },
        partition: Partition | undefined,
        order: Order,
        predicate: Predicate,
        limit: number,
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // read the matching rows as they are without a visibility
        const { visible } = query;
        if (visible === undefined) {
            return this.#readCurrent(table, query, partition, order, predicate, limit);
        }

        // decide batches of candidates, doubling a batch until each window is full or read to its end
        const isResumed = this.position !== undefined && partition === undefined;
        const resumed: Row[] = [];
        let { after } = query;
        for (let batch = limit; ; batch *= 2) {
            const following = after === undefined ? query : { ...query, after };
            const read = await this.#readCurrent(
                table,
                following,
                partition,
                order,
                predicate,
                batch,
            );
            const decided = await visible.decide(read.rows);
            const shown = read.rows.filter((_, position) => decided.has(position));

            // read on after the last row at a position, whose later changes the images replace
            if (isResumed) {
                resumed.push(...shown);
                after = read.rows.at(-1);
            }

            // stop once each window is full or read to its end
            const rows = isResumed ? resumed : shown;
            const kept = windowsOf(table, rows, partition);
            const isSettled = windowsOf(table, read.rows, partition).every(
                (window, index) => window.length < batch || (kept[index]?.length ?? 0) >= limit,
            );
            if (isSettled) {
                return { rows, sequence: read.sequence };
            }
        }
    }

    /** Read the current rows matching a windowed read up to a limit per window. */
    #readCurrent<Read>(
        table: Table,
        query: WindowRead<Read> & { readonly after?: Row },
        partition: Partition | undefined,
        order: Order,
        predicate: Predicate,
        limit: number | undefined,
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // select the matching visible rows after the read's row
        const namespace = query.namespace ?? { extras: {} };
        const selection = and(
            renderPredicate(predicate, table, namespace),
            query.visible?.candidates,
        );
        const { after } = query;

        // read one window by its index ranges
        if (partition === undefined) {
            const ranges = Order.ranges(order, table, after, namespace);

            return this.#read(table, selection, { order, ranges, limit, namespace });
        }
        // rank the rows of each partition
        else {
            const following =
                after === undefined ? undefined : Order.after(order, table, after, namespace);

            return this.#ranked(
                table,
                and(selection, following),
                partition,
                order,
                limit,
                namespace,
            );
        }
    }

    /** Add the images of the rows changed past the earlier read. */
    async #extendImages(
        table: Table,
        images: Map<string, Row | null>,
        relations: RelationView | undefined,
        seen: number,
        sequence: number,
        position: number,
    ): Promise<Map<string, Row | null>> {
        // extend the images past the earlier read
        for (const [name, image] of await this.#images(table, seen, sequence)) {
            if (!images.has(name)) {
                images.set(name, image);
            }
        }

        // add the rows whose related rows changed
        const settling = new Map(images);
        const touched =
            relations === undefined
                ? new Map<string, Row | null>()
                : await this.#settled(table, relations, position, sequence);
        for (const [name, row] of touched) {
            if (!settling.has(name)) {
                settling.set(name, row);
            }
        }

        return settling;
    }

    /** Take visible current rows without an image, and add visible images after a read's row. */
    async #merge<Read>(
        table: Table,
        rows: Row[],
        images: ReadonlyMap<string, Row | null>,
        query: WindowRead<Read> & { readonly after?: Row },
        order: Order,
        predicate: Predicate,
    ): Promise<Row[]> {
        // take the visible current rows no image replaces
        const { visible, relations } = query;
        const namespace = query.namespace ?? { extras: {} };
        const match = Predicate.compile(predicate, table);
        const kept =
            images.size === 0 ? rows : rows.filter((row) => !images.has(Key.name(table, row)));

        // take the images matching the read after its row
        const matching: Row[] = [];
        for (const image of images.values()) {
            const augmented =
                image === null
                    ? null
                    : augment(image, namespace.extras, await relations?.resolve(image));
            if (
                augmented !== null &&
                (await decides(match, predicate, table, augmented, relations)) &&
                (query.after === undefined ||
                    Order.compare(order, table, augmented, query.after) > 0)
            ) {
                matching.push(augmented);
            }
        }

        // add the visible ones, decided together
        const decided =
            visible === undefined || matching.length === 0
                ? undefined
                : await visible.decide(matching);
        kept.push(
            ...matching.filter((_, position) => decided === undefined || decided.has(position)),
        );

        return kept;
    }

    /** Read the rows related changes touched between the position and a sequence. */
    #settled(
        table: Table,
        relations: RelationView,
        from: number,
        sequence: number,
    ): Promise<Map<string, Row | null>> {
        // share the read of the same table and sequence
        const reads =
            this.#deltas.get(relations) ?? new Map<string, Promise<Map<string, Row | null>>>();
        this.#deltas.set(relations, reads);
        const name = `${table[TABLE].sqlName}:${sequence}`;
        const known = reads.get(name);
        if (known !== undefined) {
            return known;
        }

        // read the touched keys' rows as of the position
        const read = relations.delta(from, sequence).then((keys) => this.#rowsOf(table, keys));
        reads.set(name, read);

        return read;
    }

    /** Read rows by key as of the position, null for missing keys. */
    async #rowsOf(table: Table, keys: readonly Row[]): Promise<Map<string, Row | null>> {
        // start every key as missing
        const found = new Map<string, Row | null>(keys.map((key) => [Key.name(table, key), null]));

        // read the keys' rows in one statement
        const tuples = keys.map((key) => Key.tuple(table, key));
        for (const row of await this.select(table, table[TABLE].key, tuples)) {
            found.set(Key.name(table, row), row);
        }

        return found;
    }

    /** Read the logged columns of visible rows with the log's head in one statement. */
    async #read(
        table: Table,
        selection: SQL,
        {
            order = [],
            ranges = [],
            limit,
            namespace = { extras: {} },
        }: {
            readonly order?: Order;
            readonly ranges?: readonly OrderRange[];
            readonly limit?: number | undefined;
            readonly namespace?: Namespace;
        } = {},
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // read the rows with their computed values beside the head
        const query = this.database
            .select(this.#fields(table, namespace))
            .from(table)
            .where(selection)
            .orderBy(...Order.render(order, table, namespace))
            .within(ranges);
        const rows = limit === undefined ? query : query.limit(limit);

        // read live rows alone, or without a head join while the head is unchanged
        if (this.position === undefined) {
            return { rows: await rows, sequence: undefined };
        }
        const plain = await this.#readPlain(() => rows);
        if (plain !== undefined) {
            return { rows: plain.value, sequence: plain.sequence };
        }
        const read = await rows.withHead();

        return { rows: read.rows, sequence: this.#require(read.epoch, read.sequence) };
    }

    /** Read the visible rows matching a predicate with the log's head, prepared once per shape. */
    async #readMatching(
        table: Table,
        predicate: Predicate,
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // read without a head join while the head is unchanged
        const plain = await this.#readPlain(() => {
            const { prepared, literals } = this.database.state.preparedQueries.matching(
                table,
                predicate,
                "live",
                (where, slots) => this.#prepare(table, where, slots, false),
            );

            return this.#runPlain(prepared, literals);
        });
        if (plain !== undefined) {
            return { rows: plain.value, sequence: plain.sequence };
        }
        const { prepared, literals } = this.database.state.preparedQueries.matching(
            table,
            predicate,
            this.#reach(),
            (where, slots) => this.#prepare(table, where, slots, this.position !== undefined),
        );

        return this.#run(prepared, literals);
    }

    /** Read the visible row of a key with the log's head, prepared once per shape. */
    async #readKey(
        table: Table,
        key: Key,
        namespace?: Namespace,
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // key the read's shape by the key's missing parts and optional namespace identity
        const values = Key.tuple(table, key);
        const missing = values.map((value) => (value === null ? "null" : "?")).join(" ");
        const literals = values.filter((value) => value !== null);
        const prepare = (isHead: boolean) =>
            this.database.state.preparedQueries.take(
                table,
                `${isHead ? "head" : "live"} key ${missing}`,
                () => {
                    // match the key, a placeholder standing in for each present value, noting its column
                    const slots: Column[] = [];
                    const where = Key.match(table, key, (_value, column) => {
                        slots.push(column);

                        return sql.placeholder(`s${String(slots.length - 1)}`);
                    });

                    return this.#prepare(table, where, slots, isHead, namespace);
                },
                namespace,
            );

        // read without a head join while the head is unchanged
        const plain = await this.#readPlain(() => this.#runPlain(prepare(false), literals));
        if (plain !== undefined) {
            return { rows: plain.value, sequence: plain.sequence };
        }

        return this.#run(prepare(this.position !== undefined), literals);
    }

    /** Prepare a read of the table's logged columns, beside the head when requested. */
    #prepare(
        table: Table,
        where: SQL,
        slots: readonly (Column | JsonKey | undefined)[],
        isHead: boolean,
        namespace?: Namespace,
    ): PreparedQuery {
        // select the logged columns and optional computed fields, beside the head when requested
        const fields = this.#fields(table, namespace ?? { extras: {} });
        const query = this.database.select(fields).from(table).where(where);
        const statement = isHead
            ? selectBesideHead(query.numbered(), this.database.dialect)
            : query;

        return PreparedQuery.of(statement, fields, slots, this.database);
    }

    /** Run a plain prepared query without a head join and decode its rows. */
    async #runPlain(prepared: PreparedQuery, literals: readonly ColumnValue[]): Promise<Row[]> {
        const { dialect, state } = this.database;
        const read = await this.database.driver.values(
            prepared.bind(literals, dialect, state.cipher),
        );

        return prepared.projection.decode(read, dialect, EMPTY_CONCEALED, state.cipher);
    }

    /** Run a plain read while the log head stays unchanged, else absent. */
    async #readPlain<Value>(
        read: () => PromiseLike<Value>,
    ): Promise<{ readonly value: Value; readonly sequence: number } | undefined> {
        // skip live reads and unwatched databases
        if (this.position === undefined) {
            return undefined;
        }
        const before = await this.#head();
        if (before === undefined) {
            return undefined;
        }

        // run the plain read and confirm the head did not change across it
        const value = await read();
        const after = await this.#head();
        if (
            after === undefined ||
            after.epoch !== before.epoch ||
            after.sequence !== before.sequence
        ) {
            return undefined;
        }

        return { value, sequence: this.#require(before.epoch, before.sequence) };
    }

    /** Read the current log head from the commit watch outside a transaction, else absent. */
    async #head(): Promise<LogPosition | undefined> {
        // skip inside an open transaction, which may hold uncommitted writes
        if (this.database.driver.transaction !== undefined) {
            return undefined;
        }
        const { commits, name } = this.database.state;
        if (this.database.dialect !== "sqlite") {
            return commits.isSole ? commits.position : undefined;
        } else if (
            commits.isSole &&
            (name === "memory" || this.database.driver.session.isExclusive === true)
        ) {
            return commits.position;
        }

        // check SQLite's data_version so any other connection's commit invalidates the head
        const [row] = await this.database.driver.session.values("PRAGMA data_version", []);

        return commits.peek(LogColumn.integer(row?.[0]));
    }

    /** Run a prepared query with its literals, decoding its rows and the head's sequence. */
    async #run(
        prepared: PreparedQuery,
        literals: readonly ColumnValue[],
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // run the prepared statement with the literals bound
        const { dialect, state } = this.database;
        const read = await this.database.driver.values(
            prepared.bind(literals, dialect, state.cipher),
        );

        return this.#decode(read, prepared.projection);
    }

    /** Name what a read selects beside the rows: the head at a position, nothing when live. */
    #reach(): string {
        return this.position === undefined ? "live" : "head";
    }

    /** Read the first rows of each partition's window in one ranked statement, with the head. */
    async #ranked(
        table: Table,
        selection: SQL | undefined,
        partition: Partition,
        order: Order,
        limit: number | undefined,
        namespace: Namespace,
    ): Promise<{ readonly rows: Row[]; readonly sequence: number | undefined }> {
        // rank the matching rows of the partitions by the order
        const dialect = this.database.dialect;
        const projection = new Projection(this.#fields(table, namespace));
        const column = table[TABLE].column(partition.column);
        const rank = sql`ROW_NUMBER() OVER (PARTITION BY ${column} ORDER BY ${sql.join(
            Order.render(order, table, namespace),
            sql`, `,
        )})`;
        const ordinal = sql`ROW_NUMBER() OVER (ORDER BY ${sql.join(
            [column, ...Order.render(order, table, namespace)],
            sql`, `,
        )})`;
        const ranked = sql`SELECT ${projection.sql()}, ${rank} AS ${sql.identifier(RANK)}, ${ordinal} AS ordinal
            FROM ${table} WHERE ${and(inArray(column, partition.values), selection)}`;

        // take each partition's first rows in order
        const named = sql.identifier("ranked");
        const first =
            limit === undefined ? sql`` : sql` WHERE ${named}.${sql.identifier(RANK)} <= ${limit}`;
        const statement = sql`SELECT * FROM (${ranked}) AS ${named}${first} ORDER BY ${named}.ordinal`;

        // read them without a head join while the head is unchanged
        const plain = await this.#readPlain(() => this.database.values(statement));
        if (plain !== undefined) {
            return {
                rows: projection.decode(
                    plain.value,
                    dialect,
                    new Set(),
                    this.database.state.cipher,
                ),
                sequence: plain.sequence,
            };
        }

        // read them beside the head at a position
        const read = await this.database.values(
            this.position === undefined ? statement : selectBesideHead(statement, dialect),
        );

        return this.#decode(read, projection);
    }

    /** Decode a read's rows through a projection, with the head's sequence at a position. */
    #decode(
        read: unknown[][],
        projection: Projection,
    ): { readonly rows: Row[]; readonly sequence: number | undefined } {
        // decode live rows alone
        const { dialect, state } = this.database;
        if (this.position === undefined) {
            return {
                rows: projection.decode(read, dialect, EMPTY_CONCEALED, state.cipher),
                sequence: undefined,
            };
        }

        // split the head from the rows beside it
        const { epoch, sequence, rows } = splitHead(read);

        return {
            rows: projection.decode(rows, dialect, EMPTY_CONCEALED, state.cipher),
            sequence: this.#require(epoch, sequence),
        };
    }

    /** Select a table's logged columns and computed values. */
    #fields(table: Table, namespace: Namespace) {
        // return the logged columns directly when there are no computed fields
        const entries = Object.entries(namespace.extras);
        if (entries.length === 0) {
            return table[TABLE].logged;
        }
        const extras: Record<string, ReturnType<typeof Expression.select>> = {};
        for (const [name, expression] of entries) {
            extras[name] = Expression.select(expression, table, namespace);
        }

        return { ...table[TABLE].logged, ...extras };
    }

    /** Read the rows' images at the position under the overlay, none when live without one. */
    async #since(table: Table, read?: number): Promise<ReadonlyMap<string, Row | null>> {
        // put the overlay's rows over the position's images
        const images = await this.#rewound(table, read);
        const overlay = await this.#overlay?.rows(table);

        return overlay === undefined || overlay.size === 0
            ? images
            : new Map([...images, ...overlay]);
    }

    /** Read the rows' images at the position, none when live. */
    async #rewound(table: Table, read?: number): Promise<ReadonlyMap<string, Row | null>> {
        // show the live database unchanged
        if (this.position === undefined) {
            return new Map();
        }

        // refuse a positioned read without the head's sequence
        if (read === undefined) {
            throw new TypeError("a positioned read has no head");
        }

        // undo the committed changes after the position
        const images = await this.#images(table, this.position.sequence, read);
        if (!this.database.driver.transaction) {
            return images;
        }

        // undo the transaction's writes
        const undone = new Map(images);
        for (const change of (await this.database.log.readTransaction({ tables: [table] }))
            .changes) {
            const name = Key.name(table, change.key);
            if (!undone.has(name)) {
                undone.set(name, Change.before(change));
            }
        }

        return undone;
    }

    /** Require a head of the position's epoch, returning its sequence. */
    #require(epoch: string, sequence: number): number {
        if (this.position !== undefined && epoch !== this.position.epoch) {
            throw DatabaseError.of(
                "EPOCH_CONFLICT",
                `cannot read position of epoch ${this.position.epoch}: not in the log's epoch ${epoch}`,
            );
        }

        return sequence;
    }
}

/** Render a predicate over a table. */
function renderPredicate(predicate: Predicate, table: Table, namespace?: Namespace): SQL {
    return Predicate.render(predicate, Predicate.bind(table, {}, namespace));
}

/** Add a row's computed values. */
function augment(row: Row, extras: Extras, related?: RelationReader): Row {
    const entries = Object.entries(extras);

    return entries.length === 0
        ? row
        : {
              ...row,
              ...Object.fromEntries(
                  entries.map(([name, expression]) => [
                      name,
                      Expression.evaluate(expression, row, related),
                  ]),
              ),
          };
}

/** Decide a predicate on a row and read relations only when needed. */
async function decides(
    match: Match,
    predicate: Predicate,
    table: Table,
    row: Row,
    relations: RelationView | undefined,
): Promise<boolean> {
    // decide only by the fields
    const binding = {
        field: (name: string) => JsonKey.read(row, name),
        placeholder: Predicate.unbound,
        exists: () => undefined,
        search: (search: Search) => table[TABLE].requireFullText().matches(row, search),
    };
    const decided = match(binding);
    if (decided !== undefined || relations === undefined) {
        return decided === true;
    }

    // read each relation's answer, by relation and condition
    const answers = new Map<string, Map<Condition, boolean>>();
    for (const { via, where } of Predicate.relations(predicate)) {
        const answered = answers.get(via) ?? new Map<Condition, boolean>();
        answered.set(where, await relations.decide(via, where, row));
        answers.set(via, answered);
    }

    return (
        match({
            ...binding,
            exists: (via, where) => answers.get(via)?.get(where),
        }) === true
    );
}

/** Build the statement reading the rows with listed tuples, beside the log's head at a position. */
function tupleRead(
    table: Table,
    columns: readonly string[],
    dialect: Dialect,
    isPositioned: boolean,
): Statement {
    const name = `tuple:${dialect}:${isPositioned ? "head" : "live"}:${columns.join(",")}`;

    return table[TABLE].statement(name, () => {
        // join each tuple to its rows, with a head row for an empty tuple at a position
        const loggedColumns = Object.values(table[TABLE].logged);
        const head = sql.join(
            HEAD_COLUMNS.map((column) => sql`head.${sql.identifier(column)}`),
            sql`, `,
        );
        const selected = isPositioned
            ? sql`${head}, ${sql.join(loggedColumns, sql`, `)}`
            : sql.join(loggedColumns, sql`, `);

        return new Statement((value) => {
            // read the tuples beside the head at a position
            const wanted = jsonElements(value("tuples"), "wanted");
            const source = isPositioned
                ? sql`(${selectHead(dialect)}) AS head CROSS JOIN ${wanted}`
                : wanted;

            return sql`SELECT ${selected}
                FROM ${source}
                LEFT JOIN ${table} ON ${sql.join(
                    columns.map(
                        (column, index) =>
                            sql`${table[TABLE].column(column)} = ${elementValue(table[TABLE].column(column), index, dialect)}`,
                    ),
                    sql` AND `,
                )}`;
        });
    });
}

/** Read a driver row, an array of values, by the property of each selected column. */
function decodeValues(
    columns: readonly (readonly [string, Column])[],
    values: readonly unknown[],
    dialect: Dialect,
): Row {
    const read: Record<string, ColumnValue> = {};
    for (const [position, [property, column]] of columns.entries()) {
        const value = values[position];
        read[property] = value === null ? null : column.definition.decode(value, dialect);
    }

    return read;
}

/** Split rows into the windows of a partition's values, or one window without a partition. */
function windowsOf(table: Table, rows: readonly Row[], partition: Partition | undefined): Row[][] {
    // put every row in one window
    if (partition === undefined) {
        return [[...rows]];
    }

    // name each partition's window by its value in JSON form
    const column = table[TABLE].column(partition.column).definition;
    const name = (value: ColumnValue) =>
        JSON.stringify(value === null ? null : column.toJson(value));
    const windows = partition.values.map((value) => {
        const window: Row[] = [];

        return { name: name(value), window };
    });
    const byName = new Map(windows.map(({ name: named, window }) => [named, window]));

    // place each row in the window of its column's value
    for (const row of rows) {
        const value = row[partition.column];
        if (value !== undefined) {
            byName.get(name(value))?.push(row);
        }
    }

    return windows.map(({ window }) => window);
}
