import { canonicalize, Digest, present } from "@destack/schema";
import type { ContentStore } from "@destack/resource";
import { DatabaseError } from "../error/error.ts";
import {
    decodeState,
    deleteStamps,
    ENGINE,
    localState,
    namespaceState,
    readStored,
    readTables,
    type TableState,
    writeState,
} from "../migration/state.ts";
import { Key } from "../query/key.ts";
import { Order } from "../query/order.ts";
import type { DependentDescription } from "../dependent/description.ts";
import { elementValue, jsonElements } from "../query/statement.ts";
import { and, eq, isNull, sql } from "../sql/index.ts";
import type { Column } from "../table/column.ts";
import type { Row } from "../table/row.ts";
import { TABLE, Table, type TableDefinition } from "../table/table.ts";
import type { DatabaseConnection } from "./connection.ts";
import { type RowRewrite, SnapshotManifest, SnapshotPage, type SnapshotTable } from "./page.ts";
import { type RowDifference, type RowPage, SnapshotRows } from "./rows.ts";

/** The most rows one statement writes: 1024 rows of about 500 B are 500 kB. */
const BATCH_ROWS = 1024;

/** The most rows a round retains for a later step: 8192 rows of about 500 B are 4 MB. */
const BACKLOG_ROWS = 8192;

/**
 * The blocked rows a batch writes apart before the rest waits for the next round.
 *
 * Each takes up to 10 savepoints of about 30 us, so a batch loses 5 ms at most, a million rows 5 s.
 */
const BLOCKED_ROWS = 16;

/** Rows a restore deletes. */
interface Deletion {
    /** The table's name. */
    readonly name: string;
    /** The rows. */
    readonly rows: readonly Row[];
    /** Whether the snapshot lacks the rows, else a later round inserts them again. */
    readonly isGone: boolean;
}

/** What one round of a restore wrote and left. */
class Round {
    /** Whether it wrote or deleted a row. */
    isWritten = false;
    /** Whether it deleted a row that returns. */
    isOpened = false;
    /** Why a row that returns could not be deleted. */
    refusal: Error | undefined;
    /** The count of rows other rows blocked, by table. */
    readonly blocked = new Map<string, number>();
    /** The tables whose returning rows its deletions took. */
    readonly returning = new Set<string>();

    /** Count what a write of some rows wrote and left. */
    count(name: string, written: number, blocked: number): void {
        this.isWritten ||= written > 0;
        if (blocked > 0) {
            this.blocked.set(name, (this.blocked.get(name) ?? 0) + blocked);
        }
    }

    /** The count of rows it left. */
    get size(): number {
        return [...this.blocked.values()].reduce((sum, count) => sum + count, 0);
    }
}

/** Rows a round writes later, by table, without the rows of a table once there are too many. */
class Backlog {
    /** The rows by table, absent for a table to walk again. */
    readonly rows = new Map<string, Row[] | undefined>();
    /** The count of all rows. */
    #size = 0;

    /** Check whether a table's rows were dropped. */
    isDropped(name: string): boolean {
        return this.rows.has(name) && this.rows.get(name) === undefined;
    }

    /** Add rows of a table, or drop all of its rows past the bound. */
    add(name: string, rows: readonly Row[]): void {
        const retained = this.rows.get(name) ?? [];
        if (rows.length === 0 || this.isDropped(name)) {
            return;
        } else if (this.#size + rows.length > BACKLOG_ROWS) {
            this.#size -= retained.length;
            this.rows.set(name, undefined);
        } else {
            this.#size += rows.length;
            this.rows.set(name, retained);
            retained.push(...rows);
        }
    }
}

/** How a restore treats the tables and rows it meets. */
export interface RestoreOptions {
    /** Rewrite each row of the snapshot, such as unwrapping its host-bound values. */
    readonly rewrite?: RowRewrite;
    /** The snapshot whose rows the tables have, which spares reading them. */
    readonly base?: Digest;
    /** Choose the rows to restore, leaving the others as they are. */
    readonly filter?: (table: Table, row: Row) => boolean;
    /** Whether tables of another state are replaced whole instead of refused. */
    readonly isReplacing?: boolean;
    /** Write more in the transaction of the restore, after its rows. */
    readonly after?: (transaction: DatabaseConnection) => Promise<void>;
}

/** The restore of a snapshot into a database, in one open transaction. */
export class DatabaseRestore {
    /** The transaction the restore writes in. */
    readonly #database: DatabaseConnection;
    /** The snapshot. */
    readonly #manifest: SnapshotManifest;
    /** The store with the snapshot's pages. */
    readonly #store: Pick<ContentStore, "read">;
    /** How the restore treats the tables and rows. */
    readonly #options: RestoreOptions;
    /** The applied states once every table has the snapshot's, by name. */
    readonly #states = new Map<string, TableState>();
    /** The tables as their states describe them, by name. */
    readonly #tables = new Map<string, Table>();
    /** The snapshot's rows of the tables, by name. */
    readonly #snapshots = new Map<string, SnapshotRows>();
    /** The names of the tables whose rows the restore compares. */
    readonly #restored = new Set<string>();

    /** Restore a snapshot from a store in a transaction. */
    constructor(
        database: DatabaseConnection,
        manifest: SnapshotManifest,
        store: Pick<ContentStore, "read">,
        options: RestoreOptions,
    ) {
        // store the transaction, the snapshot with its store and the options
        this.#database = database;
        this.#manifest = manifest;
        this.#store = store;
        this.#options = options;
    }

    /** Read a database's applied tables by their names in it. */
    static async applied(
        database: DatabaseConnection,
    ): Promise<Map<string, Pick<SnapshotTable, "manager" | "state">>> {
        // decode each table's state under its name outside the namespace
        const { namespace } = database.state;
        const tables = new Map<string, Pick<SnapshotTable, "manager" | "state">>();
        for (const stored of await readStored(database, await readTables(database))) {
            const decoded = await decodeState(database, stored);
            const state = localState(decoded.state, namespace);
            tables.set(state.table.name, { manager: stored.manager, state });
        }

        return tables;
    }

    /** List the tables among some states whose rows triggers derive from another table's. */
    static derived(states: Iterable<TableState>): Set<string> {
        return new Set(
            [...states].flatMap((state) =>
                (state.multikeyIndexes ?? []).map((index) => index.entryTable),
            ),
        );
    }

    /**
     * Restore some tables: those of another state first, then rows until none differs.
     *
     * A round walks the tables with blocked rows again, a million rows in about 8 s.
     * Values that each moved to the next row take a few rounds, as their rows are deleted together.
     * Rows that others outside depend on stay, and free 1024 values a round: a million take hours.
     */
    async run(names: readonly string[]): Promise<void> {
        // give the tables the snapshot's states
        const applied = await this.#describe(names);
        const replaced = await this.#replace(applied);
        if (replaced.size > 0) {
            await this.#describe(names);
        }

        // take the base's pages as the present ones of the first round, and none of a replaced table
        const { base } = this.#options;
        const basePages = new Map<string, readonly SnapshotPage[]>();
        if (base !== undefined) {
            const { tables } = await SnapshotManifest.read(this.#store, base);
            for (const name of this.#restored) {
                const pages = replaced.has(name) ? [] : tables[name]?.pages;
                if (pages !== undefined) {
                    basePages.set(name, pages);
                }
            }
        }

        // write rounds until no row is blocked, each leaving fewer unless it deleted some
        let round = await this.#write([...this.#restored], basePages, false);
        while (round.blocked.size > 0) {
            // open circles of taken unique values once a round writes nothing, or leaves many rows
            const isOpening = !round.isWritten || round.size > BATCH_ROWS;
            const next = await this.#write([...round.blocked.keys()], new Map(), isOpening);
            const [first] = next.blocked.keys();
            if (!round.isWritten && !next.isWritten) {
                throw (
                    next.refusal ??
                    DatabaseError.of(
                        "REFERENCE_BLOCKED",
                        `cannot restore table '${first}': other rows block its rows`,
                    )
                );
            } else if (next.isWritten && !next.isOpened && next.size >= round.size) {
                throw DatabaseError.of(
                    "DATABASE_BROKEN",
                    `cannot restore table '${first}': its rows differ from the snapshot once written`,
                );
            }
            round = next;
        }
    }

    /** Read the applied tables, and list those to restore. */
    async #describe(
        names: readonly string[],
    ): Promise<ReadonlyMap<string, Pick<SnapshotTable, "manager" | "state">>> {
        // describe the tables again where some were replaced
        const applied = await DatabaseRestore.applied(this.#database);
        this.#states.clear();
        this.#tables.clear();
        this.#snapshots.clear();
        this.#restored.clear();
        for (const [name, { state }] of applied) {
            this.#states.set(name, state);
        }

        // leave out the tables that triggers fill
        const derived = DatabaseRestore.derived(this.#states.values());
        for (const name of [...names, ...Object.keys(this.#manifest.tables)]) {
            if (!derived.has(name)) {
                this.#restored.add(name);
            }
        }

        return applied;
    }

    /** Write one round into some tables, from one walk of each unless many of its rows differ. */
    async #write(
        names: readonly string[],
        basePages: ReadonlyMap<string, readonly SnapshotPage[]>,
        isOpening: boolean,
    ): Promise<Round> {
        // update before deleting, so that a row that moved away stays when its earlier parent goes
        const round = new Round();
        const gone = new Backlog();
        const missing = new Backlog();
        for (const name of names) {
            await this.#update(name, basePages.get(name), { round, gone, missing, isOpening });
        }

        // delete the rows the snapshot lacks, with everything that depends on them
        for (const name of this.#dependentsFirst(new Set(gone.rows.keys()))) {
            await this.#delete(name, gone.rows.get(name), basePages.get(name), round);
        }

        // insert once the unique values of the deleted rows are free
        for (const name of missing.rows.keys()) {
            if (!round.returning.has(name)) {
                const rows = missing.rows.get(name);
                await this.#eachBatch(name, "missing", rows, basePages.get(name), (batch) =>
                    this.#insert(name, batch, round),
                );
            }
        }

        // walk the present rows of the tables whose returning rows the deletions took
        for (const name of round.returning) {
            round.blocked.delete(name);
            const others = await this.#eachBatch(name, "missing", undefined, undefined, (batch) =>
                this.#insert(name, batch, round),
            );
            round.count(name, 0, others);
        }

        return round;
    }

    /** Update a table's changed rows, and retain the other differences for later steps. */
    async #update(
        name: string,
        basePages: readonly SnapshotPage[] | undefined,
        step: {
            readonly round: Round;
            readonly gone: Backlog;
            readonly missing: Backlog;
            readonly isOpening: boolean;
        },
    ): Promise<void> {
        // update the rows of a batch, and open the circles of those still blocked
        const { round, isOpening } = step;
        const table = this.#table(name);
        const write = async (rows: readonly Row[]) => {
            const blocked = await this.#set(table, rows);
            const left = isOpening ? await this.#open(name, blocked, round) : blocked;
            round.count(name, rows.length - left.length, left.length);
        };

        // walk the table, reading no missing page once their rows are dropped
        let batch: Row[] = [];
        for await (const difference of this.#differences(name, basePages)) {
            if (difference.kind === "changed") {
                batch.push(...(await this.#chosen(table, difference)));
                if (batch.length === BATCH_ROWS) {
                    await write(batch);
                    batch = [];
                }
            } else if (!step[difference.kind].isDropped(name)) {
                step[difference.kind].add(name, await this.#chosen(table, difference));
            }
        }
        await write(batch);
    }

    /** Delete blocked rows that return in a later step, answering those that cannot be deleted. */
    async #open(name: string, rows: readonly Row[], round: Round): Promise<readonly Row[]> {
        // delete many rows together unless that takes others from outside
        const table = this.#table(name);
        if (rows.length > BLOCKED_ROWS) {
            const outside = await this.#outside({ name, rows, isGone: false }, round.returning);
            if (outside === undefined) {
                await this.#database.remove(table, rows);
                round.returning.add(name);
                round.isOpened = true;

                return [];
            }
        }

        // free the values row by row
        const refused: Row[] = [];
        for (const row of rows) {
            // update a row whose value an earlier deletion freed
            const blocked = await this.#set(table, [row]);
            if (blocked.length === 0) {
                continue;
            }

            // delete the row unless that takes others from outside
            const deletion = { name, rows: [row], isGone: false };
            const outside = await this.#outside(deletion, round.returning);
            if (outside === undefined) {
                await this.#database.remove(table, [row]);
                round.returning.add(name);
                round.isOpened = true;
            } else {
                round.refusal ??= outside;
                refused.push(row);
            }
        }

        return refused;
    }

    /** Delete a table's rows that the snapshot lacks. */
    async #delete(
        name: string,
        gone: readonly Row[] | undefined,
        basePages: readonly SnapshotPage[] | undefined,
        round: Round,
    ): Promise<void> {
        await this.#eachBatch(name, "gone", gone, basePages, async (rows) => {
            // refuse what the deletion would take from outside
            const outside = await this.#outside({ name, rows, isGone: true }, round.returning);
            if (outside !== undefined) {
                throw outside;
            }

            // delete the rows
            const left = await this.#attempt(rows, (database, given) =>
                database.remove(this.#table(name), given),
            );
            round.count(name, rows.length - left.length, left.length);
        });
    }

    /** Insert rows the table lacks. */
    async #insert(name: string, rows: readonly Row[], round: Round): Promise<void> {
        const left = await this.#attempt(rows, async (database, given) => {
            await database.insert(this.#table(name)).values(given);
        });
        round.count(name, rows.length - left.length, left.length);
    }

    /** Write the rows of one kind in batches, walking the table unless given them. */
    async #eachBatch(
        name: string,
        kind: RowDifference["kind"],
        given: readonly Row[] | undefined,
        basePages: readonly SnapshotPage[] | undefined,
        write: (rows: readonly Row[]) => Promise<void>,
    ): Promise<number> {
        // write the given rows
        if (given !== undefined) {
            for (let start = 0; start < given.length; start += BATCH_ROWS) {
                await write(given.slice(start, start + BATCH_ROWS));
            }

            return 0;
        }

        // walk the table, counting the rows of other kinds
        const table = this.#table(name);
        let batch: Row[] = [];
        let others = 0;
        for await (const difference of this.#differences(name, basePages)) {
            // pass a missing page unread
            if (difference.kind !== kind) {
                others +=
                    difference.kind === "missing"
                        ? 1
                        : (await this.#chosen(table, difference)).length;
                continue;
            }

            // write full batches
            batch.push(...(await this.#chosen(table, difference)));
            if (batch.length >= BATCH_ROWS) {
                await write(batch);
                batch = [];
            }
        }
        if (batch.length > 0) {
            await write(batch);
        }

        return others;
    }

    /** Walk a table's present rows, or those of the base's pages, beside the snapshot's. */
    #differences(
        name: string,
        basePages: readonly SnapshotPage[] | undefined,
    ): AsyncGenerator<RowDifference> {
        const table = this.#table(name);
        const pages =
            basePages === undefined ? this.#presentPages(table) : this.#basePages(table, basePages);

        return this.#snapshot(name).differences(pages);
    }

    /** Read the rows of a difference that the restore covers. */
    async #chosen(table: Table, difference: RowDifference): Promise<Row[]> {
        return (await difference.read()).filter((row) => this.#isChosen(table, row));
    }

    /** Write rows together, or in halves where some are blocked, answering the unwritten ones. */
    async #attempt(
        rows: readonly Row[],
        write: (database: DatabaseConnection, rows: readonly Row[]) => Promise<void>,
    ): Promise<readonly Row[]> {
        // split the later half first, as it may free the values of the earlier one
        const waiting: (readonly Row[])[] = rows.length === 0 ? [] : [rows];
        const blocked: Row[] = [];
        for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
            const given = next;
            if (await this.#isWritten((database) => write(database, given))) {
                continue;
            }

            // stop at a single row, and at too many of them
            if (given.length === 1) {
                blocked.push(...given);
                if (blocked.length === BLOCKED_ROWS) {
                    break;
                }
            } else {
                const middle = Math.ceil(given.length / 2);
                waiting.push(given.slice(0, middle), given.slice(middle));
            }
        }

        // list them in the order given
        return [...waiting.flat(), ...blocked.toReversed()];
    }

    /** Write in a savepoint, answering whether no other row blocked it. */
    async #isWritten(write: (database: DatabaseConnection) => Promise<void>): Promise<boolean> {
        try {
            await this.#database.transaction(write);

            return true;
        } catch (error) {
            if (
                DatabaseError.is(error, "ROW_EXISTS") ||
                DatabaseError.is(error, "REFERENCE_BLOCKED")
            ) {
                return false;
            }
            throw error;
        }
    }

    /** Find a row outside the restore that a deletion takes, adding tables of returning rows. */
    async #outside(
        deletion: Deletion,
        returning: Set<string>,
        seen: Set<string> = new Set(),
    ): Promise<Error | undefined> {
        // follow each cascade from the deleted rows
        const cascades = this.#references().filter(
            ({ table, onDelete }) => table === deletion.name && onDelete === "cascade",
        );
        for (const reference of cascades) {
            // read the rows the deletion takes, page by page
            const { source } = reference;
            const table = this.#table(source);
            const isRestored = this.#restored.has(source);
            for await (const read of this.#referencing(reference, deletion.rows)) {
                // pass rows met before in a table that references itself
                const rows = read.filter((row) => !seen.has(Key.name(table, row)));
                if (source === deletion.name) {
                    for (const row of rows) {
                        seen.add(Key.name(table, row));
                    }
                }

                // refuse a row nobody restores, unless its parent goes for good
                const refused = rows.find((row) =>
                    isRestored ? !this.#isChosen(table, row) : !deletion.isGone,
                );
                if (refused !== undefined) {
                    return DatabaseError.of(
                        "REFERENCE_BLOCKED",
                        `cannot restore table '${deletion.name}': deleting its row takes '${Key.name(table, refused)}', which the restore does not cover`,
                    );
                }

                // sort the rows into those that go and those that return
                const gone: Row[] = [];
                const staying: Row[] = [];
                for (const row of rows) {
                    const isStaying = isRestored && (await this.#snapshot(source).has(row));
                    (isStaying ? staying : gone).push(row);
                }
                if (staying.length > 0) {
                    returning.add(source);
                }

                // follow both
                for (const [followed, isGone] of [
                    [gone, true],
                    [staying, false],
                ] as const) {
                    const outside =
                        followed.length === 0
                            ? undefined
                            : await this.#outside(
                                  { name: source, rows: followed, isGone },
                                  returning,
                                  seen,
                              );
                    if (outside !== undefined) {
                        return outside;
                    }
                }
            }
        }

        return undefined;
    }

    /** Read the rows that reference some rows of a table, in pages. */
    async *#referencing(
        reference: DependentDescription,
        rows: readonly Row[],
    ): AsyncGenerator<Row[]> {
        // read the referenced values, a row without one referenced by none
        const parent = this.#table(reference.table)[TABLE];
        const tuples = rows
            .map((row) =>
                reference.keys.map(({ references }) => {
                    const [property, column] = propertyOf(parent, references);
                    const value = row[property] ?? null;

                    return value === null ? null : column.definition.toJson(value);
                }),
            )
            .filter((values) => !values.includes(null));
        if (tuples.length === 0) {
            return;
        }

        // match the columns against the tuples of one bound JSON array
        const { dialect } = this.#database;
        const table = this.#table(reference.source);
        const columns = reference.keys.map(({ column }) => propertyOf(table[TABLE], column)[1]);
        const values = columns.map((column, index) => elementValue(column, index, dialect));
        const wanted = jsonElements(sql.param(JSON.stringify(tuples)), "wanted");
        const matching = sql`(${sql.join(columns, sql`, `)}) IN (SELECT ${sql.join(values, sql`, `)} FROM ${wanted})`;
        const conditions = reference.where.map(({ column, value }) => {
            const [, compared] = propertyOf(table[TABLE], column);

            return value === null ? isNull(compared) : eq(compared, value);
        });

        // read them in key order
        const order = Order.complete([], table);
        let last: Row | undefined;
        do {
            const after = last === undefined ? undefined : Order.after(order, table, last);
            const page: Row[] = await this.#database
                .select()
                .from(table)
                .where(and(matching, ...conditions, after))
                .orderBy(...Order.render(order, table))
                .limit(BATCH_ROWS);
            yield page;
            last = page.length === BATCH_ROWS ? page.at(-1) : undefined;
        } while (last !== undefined);
    }

    /** List the references between the applied tables, by foreign key or by trigger. */
    #references(): DependentDescription[] {
        // leave out the tables that triggers fill
        const derived = DatabaseRestore.derived(this.#states.values());
        const states = [...this.#states.values()].filter(({ table }) => !derived.has(table.name));

        // list each state's foreign keys, then its dependents
        const references: DependentDescription[] = [];
        for (const { table, dependents = [] } of states) {
            for (const constraint of table.constraints) {
                if (constraint.kind === "foreignKey") {
                    references.push({
                        table: constraint.table,
                        source: table.name,
                        keys: constraint.columns.map((column, index) => ({
                            column,
                            references: present(
                                constraint.references[index],
                                `the column '${column}' references`,
                            ),
                        })),
                        where: [],
                        onDelete: constraint.onDelete === "cascade" ? "cascade" : "restrict",
                    });
                }
            }
            references.push(...dependents);
        }

        return references;
    }

    /** Order some tables so that each comes after those that reference it. */
    #dependentsFirst(names: ReadonlySet<string>): Set<string> {
        // visit the tables that reference a table before it, a circle in any order
        const references = this.#references();
        const visited = new Set<string>();
        const ordered = new Set<string>();
        const visit = (name: string) => {
            if (visited.has(name)) {
                return;
            }
            visited.add(name);
            for (const { source } of references.filter(({ table }) => table === name)) {
                visit(source);
            }
            if (names.has(name)) {
                ordered.add(name);
            }
        };
        for (const name of names) {
            visit(name);
        }

        return ordered;
    }

    /** Order the snapshot's rows of a table. */
    #snapshot(name: string): SnapshotRows {
        let rows = this.#snapshots.get(name);
        if (rows === undefined) {
            // decode them as the table, or as the snapshot's own state while another one is applied
            const { state, pages } = present(this.#manifest.tables[name], `the table '${name}'`);
            const applied = present(this.#states.get(name), `the state of '${name}'`);
            const isSame = columnsOf(applied) === columnsOf(state);
            const table = isSame ? this.#table(name) : Table.describe(state);
            const isKeyed = isSame || keyOf(table) === keyOf(this.#table(name));
            rows = new SnapshotRows(table, isKeyed ? pages : [], (page) => this.#read(table, page));
            this.#snapshots.set(name, rows);
        }

        return rows;
    }

    /** Describe an applied table. */
    #table(name: string): Table {
        let table = this.#tables.get(name);
        if (table === undefined) {
            table = Table.describe(present(this.#states.get(name), `the state of '${name}'`));
            this.#tables.set(name, table);
        }

        return table;
    }

    /** Set every column of some rows but their key, answering the blocked ones. */
    #set(table: Table, rows: readonly Row[]): Promise<readonly Row[]> {
        // take the stored columns but the key's
        const { key } = table[TABLE];
        const columns = table[TABLE].entries
            .filter(
                ([property, column]) =>
                    !key.includes(property) && column.definition.generated === undefined,
            )
            .map(([property]) => property);

        return this.#attempt(rows, async (database, given) => {
            for (const row of given) {
                const values = Object.fromEntries(
                    columns.map((property) => [property, row[property]]),
                );
                await database.update(table).set(values).where(Key.match(table, row));
            }
        });
    }

    /** Check whether the restore covers a row. */
    #isChosen(table: Table, row: Row): boolean {
        return this.#options.filter?.(table, row) ?? true;
    }

    /** List the pages of a table's present rows. */
    async *#presentPages(table: Table): AsyncGenerator<RowPage> {
        // digest the rows as a snapshot does
        const { crypto } = this.#database.state.environment;
        for await (const { rows, text } of SnapshotPage.list(this.#database, table, {})) {
            yield { digest: await Digest.of(text, crypto), read: async () => rows };
        }
    }

    /** List the pages of the snapshot whose rows the table has. */
    async *#basePages(table: Table, pages: readonly SnapshotPage[]): AsyncGenerator<RowPage> {
        for (const page of pages) {
            yield { digest: page.rows, read: () => this.#read(table, page) };
        }
    }

    /** Read a page's rows, rewritten. */
    async #read(table: Table, page: SnapshotPage): Promise<Row[]> {
        // read the page, then rewrite each row
        const { environment } = this.#database.state;
        const rows = await SnapshotPage.read(this.#store, page, table, environment);
        const { rewrite } = this.#options;

        return rewrite === undefined
            ? rows
            : await Promise.all(rows.map((row) => rewrite(table, row)));
    }

    /** Replace the tables of another state than the snapshot's, answering the replaced ones. */
    async #replace(
        applied: ReadonlyMap<string, Pick<SnapshotTable, "manager" | "state">>,
    ): Promise<ReadonlySet<string>> {
        // find the tables whose rows another state describes
        const { dialect } = this.#database;
        const tables = Object.entries(this.#manifest.tables);
        const others = tables
            .filter(([name, { state }]) => {
                const current = applied.get(name)?.state;
                const shape = state.table.dialect === dialect ? shapeOf : columnsOf;

                return current === undefined || shape(current) !== shape(state);
            })
            .map(([name]) => name);
        if (others.length === 0) {
            return new Set();
        }

        // refuse them unless required, for some rows alone, and from the other dialect
        const { isReplacing, filter } = this.#options;
        const isForeign = tables.some(([, { state }]) => state.table.dialect !== dialect);
        if (isReplacing !== true || filter !== undefined || isForeign) {
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                `cannot restore table '${others.join("', '")}': its state is not the snapshot's`,
            );
        }

        // add the tables that reference them or that their triggers fill
        const replaced = DatabaseRestore.#replacing(new Set(others), applied);
        const lacking = [...replaced].find((name) => this.#manifest.tables[name] === undefined);
        if (lacking !== undefined) {
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                `cannot replace the tables that table '${lacking}' references: the snapshot lacks it`,
            );
        }

        // delete the rows the snapshot lacks, with everything that depends on them
        let leaving = new Set(
            [...replaced].filter((name) => this.#restored.has(name) && this.#states.has(name)),
        );
        while (leaving.size > 0) {
            // delete those no other row blocks
            const round = new Round();
            for (const name of this.#dependentsFirst(leaving)) {
                await this.#delete(name, undefined, undefined, round);
            }

            // fail once none can go
            const blocked = new Set(round.blocked.keys());
            if (blocked.size > 0 && !round.isWritten) {
                throw DatabaseError.of(
                    "REFERENCE_BLOCKED",
                    `cannot replace table '${[...blocked].join("', '")}': other rows block its rows`,
                );
            }
            leaving = blocked;
        }

        // drop the applied ones, then create all as the snapshot has them
        await this.#drop(replaced, applied);
        await this.#create(replaced, applied);

        return replaced;
    }

    /** Drop some applied tables, logging the deletion of each row. */
    async #drop(
        replaced: ReadonlySet<string>,
        applied: ReadonlyMap<string, Pick<SnapshotTable, "manager" | "state">>,
    ): Promise<void> {
        // delete the rows as a replica does, as the rows that depend on them stay
        const leaving = [...applied.values()].filter(({ state }) => replaced.has(state.table.name));
        const derived = DatabaseRestore.derived(leaving.map(({ state }) => state));
        await this.#database.log.asReplica(async () => {
            for (const { state } of leaving) {
                if (!derived.has(state.table.name)) {
                    await this.#database.delete(Table.describe(state));
                }
            }
        });
        await this.#settle();

        // plan each manager's tables without them
        const scope = await this.#database.log.scope();
        for (const manager of new Set(leaving.map((table) => table.manager))) {
            const own = [...applied.values()].filter((table) => table.manager === manager);
            const dropped = own.filter(({ state }) => replaced.has(state.table.name));
            const plan = await this.#database.plan(
                {
                    declared: own
                        .filter((table) => !dropped.includes(table))
                        .map(({ state }) => state),
                    purged: [...new Set(dropped.map(({ state }) => state.package.id))],
                },
                manager,
            );
            if (plan.dropped.length !== dropped.length) {
                throw DatabaseError.of(
                    "MIGRATION_BROKEN",
                    `cannot replace the tables of '${manager}': the plan drops '${plan.dropped.join("', '")}'`,
                );
            }
            await this.#database.apply(plan, manager, scope);
        }
    }

    /** Create the dropped tables in the snapshot's states, and record the states of the others. */
    async #create(
        replaced: ReadonlySet<string>,
        applied: ReadonlyMap<string, Pick<SnapshotTable, "manager" | "state">>,
    ): Promise<void> {
        // record the release of the tables that stay
        const { namespace, clock } = this.#database.state;
        const tables = Object.entries(this.#manifest.tables);
        const staying = tables.filter(([name]) => !replaced.has(name));
        for (const [name, { state }] of staying) {
            const current = present(applied.get(name), `the applied state of '${name}'`);
            if (canonicalize(current.state) !== canonicalize(released(current.state, state))) {
                const next = namespaceState(released(current.state, state), namespace);
                await deleteStamps(this.#database, current.manager);
                await this.#database.executeScript(
                    writeState(
                        { state: next, engine: ENGINE },
                        current.manager,
                        clock.now(),
                        namespace,
                    ),
                    new Set(),
                );
            }
        }

        // plan each manager's tables with the ones to create
        const scope = await this.#database.log.scope();
        const remaining = await DatabaseRestore.applied(this.#database);
        const created = tables.filter(([name]) => replaced.has(name)).map(([, table]) => table);
        for (const manager of new Set(created.map((table) => table.manager))) {
            const declared = [...remaining.values(), ...created]
                .filter((table) => table.manager === manager)
                .map(({ state }) => state);
            const plan = await this.#database.plan({ declared }, manager);
            await this.#database.apply(plan, manager, scope);
        }

        // declare them as created
        this.#database.state.declare(created.map(({ state }) => Table.describe(state)));
    }

    /** Check the deferred references now, as PostgreSQL alters no table with checks left. */
    async #settle(): Promise<void> {
        if (this.#database.dialect === "postgresql") {
            await this.#database.executeScript(
                "SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED",
                new Set(),
            );
        }
    }

    /** Add to some tables those that reference them and those their triggers fill. */
    static #replacing(
        names: ReadonlySet<string>,
        applied: ReadonlyMap<string, Pick<SnapshotTable, "manager" | "state">>,
    ): Set<string> {
        const found = new Set(names);
        for (const name of found) {
            // add the tables with a foreign key to it
            for (const { state } of applied.values()) {
                const isReferencing = state.table.constraints.some(
                    (constraint) => constraint.kind === "foreignKey" && constraint.table === name,
                );
                if (isReferencing) {
                    found.add(state.table.name);
                }
            }

            // add the entry tables of its multikey indexes
            for (const index of applied.get(name)?.state.multikeyIndexes ?? []) {
                found.add(index.entryTable);
            }
        }

        return found;
    }
}

/** Write what describes a table's rows: its state without its release and the engine's own keys. */
function shapeOf(state: TableState): string {
    const { package: owner, logTriggerKey: _log, fullTextCacheKey: _text, ...shape } = state;

    return canonicalize({ ...shape, package: owner.id });
}

/** Write a table's columns without their SQL, as a snapshot of the other dialect compares. */
function columnsOf(state: TableState): string {
    return canonicalize(
        state.table.columns.map(({ name, kind, nullable }) => ({ name, kind, nullable })),
    );
}

/** Take a state with another one's release. */
function released(state: TableState, other: TableState): TableState {
    return { ...state, package: other.package };
}

/** Write a table's key columns with their kinds. */
function keyOf(table: Table): string {
    const definition = table[TABLE];

    return JSON.stringify(
        definition.key.map((name) => [name, definition.column(name).definition.kind]),
    );
}

/** Find a column of a table by its SQL name, with its property. */
function propertyOf(definition: TableDefinition, name: string): readonly [string, Column] {
    return present(
        definition.entries.find(([, column]) => column.definition.name === name),
        `the column '${name}' of '${definition.name}'`,
    );
}
