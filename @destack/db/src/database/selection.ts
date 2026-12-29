import type { ContentStore } from "@destack/resource";
import { canonicalize, present } from "@destack/schema";
import { DatabaseError } from "../error/error.ts";
import { localState, readState } from "../migration/state.ts";
import { Condition, type OpenCondition } from "../query/condition.ts";
import { Key } from "../query/key.ts";
import type { Row } from "../table/row.ts";
import { TABLE, type Table } from "../table/table.ts";
import type { DatabaseConnection, DatabaseEnvironment } from "./connection.ts";
import { propertyOf, RowReference } from "./reference.ts";
import { DatabaseSnapshot, type RowRewrite } from "./snapshot.ts";

/** What the rows are selected from. */
export interface DatabaseSelectionOptions {
    /** The snapshot to select from. */
    readonly snapshot: DatabaseSnapshot;
    /** The snapshot of the present rows, absent for a file. */
    readonly base?: DatabaseSnapshot | undefined;
    /** The store with the pages of both. */
    readonly store: Pick<ContentStore, "read">;
    /** The condition of the selected rows by the SQL name of their table, absent for all rows. */
    readonly roots?: ReadonlyMap<string, OpenCondition>;
    /** Rewrite each row of the snapshot, such as with the identifiers of the present rows. */
    readonly rewrite?: RowRewrite | undefined;
    /** Read which of a table's rows in the snapshot may be selected, all by default. */
    readonly permitted?: (table: Table, rows: readonly Row[]) => Promise<ReadonlySet<Row>>;
}

/** A selected row, its values in the order of its table's references. */
interface SelectedRow {
    /** Whether the snapshot has it, not only the present rows. */
    readonly isStored: boolean;
    /** Whether only its owner selects it. */
    readonly isOwned: boolean;
    /** The values that it references other rows by, absent for none. */
    readonly values: readonly (string | undefined)[];
    /** The values that others reference it by, absent for none. */
    readonly targets: readonly (string | undefined)[];
}

/** A reference of a selected row to a row without selection. */
interface OpenReference {
    /** The SQL name of the row's table. */
    readonly table: string;
    /** The row's key. */
    readonly key: string;
    /** The references with the same columns, one for each table they may be to. */
    readonly references: readonly RowReference[];
    /** The values of the columns. */
    readonly values: string;
}

/**
 * The rows of a snapshot that match a condition, with the rows they own and reference.
 *
 * A selection of some rows stores those, and one of all rows stores the omitted ones.
 * A million stored rows are about 470 MB, so a copy of a whole space stores none of them.
 */
export class DatabaseSelection {
    /** The tables by SQL name. */
    readonly #tables: ReadonlyMap<string, Table>;
    /** The references between them. */
    readonly #references: readonly RowReference[];
    /** Decide by table which rows match the condition, absent for all rows. */
    readonly #roots: ReadonlyMap<string, (row: Row) => boolean> | undefined;
    /** What the rows are read with. */
    readonly #environment: DatabaseEnvironment;
    /** What the rows are selected from. */
    readonly #options: DatabaseSelectionOptions;

    /** The selected rows by table and key. */
    readonly #rows = new Map<string, Map<string, SelectedRow>>();
    /** The values by which others reference the selected rows, by reference. */
    readonly #targets = new Map<RowReference, Set<string>>();
    /** The references to absent rows, by table and key. */
    readonly #cleared = new Map<string, Map<string, RowReference[]>>();
    /** The values by which others reference the omitted rows, by reference. */
    readonly #omittedTargets = new Map<RowReference, Set<string>>();
    /** The keys of the omitted rows, by table. */
    readonly #omitted = new Map<string, Set<string>>();

    /** Start without rows. */
    private constructor(
        tables: ReadonlyMap<string, Table>,
        references: readonly RowReference[],
        roots: ReadonlyMap<string, (row: Row) => boolean> | undefined,
        environment: DatabaseEnvironment,
        options: DatabaseSelectionOptions,
    ) {
        // store what the rows are read from
        this.#tables = tables;
        this.#references = references;
        this.#roots = roots;
        this.#environment = environment;
        this.#options = options;
    }

    /** Select rows of a snapshot with the rows they own and reference. */
    static async of(
        database: DatabaseConnection,
        declared: readonly Table[],
        options: DatabaseSelectionOptions,
    ): Promise<DatabaseSelection> {
        // list the tables of the snapshot, with the references between them
        const tables = new Map(
            declared.flatMap((table) => {
                const { sqlName, ciphertext } = table[TABLE];

                return options.snapshot.tables[sqlName] === undefined
                    ? []
                    : [[sqlName, ciphertext]];
            }),
        );
        const applied = await readState(database);
        const states = applied.map(({ state }) => localState(state, database.state.namespace));
        const references = [
            ...RowReference.foreignKeys(states),
            ...RowReference.dependents(states),
        ].filter(({ table, source }) => tables.has(table) && tables.has(source));

        // match the conditions
        const { roots } = options;
        const matchers = [...tables].flatMap(([name, table]) => {
            // skip a table without a condition
            const condition = roots?.get(name);
            if (condition === undefined) {
                return [];
            }

            // match its rows
            const isMatching = Condition.matcher(condition, table, (placeholder) => {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `condition is invalid: '${placeholder}' has no value`,
                );
            });

            return [[name, (row: Row) => isMatching(table[TABLE].encodeRecord(row))] as const];
        });

        // omit rows of all, or select some with the rows they reference
        const { environment } = database.state;
        const matching = roots === undefined ? undefined : new Map(matchers);
        const selection = new DatabaseSelection(tables, references, matching, environment, options);
        if (matching === undefined) {
            await selection.#omitUnpermitted();
        } else {
            await selection.#addOwned(matching);
            await selection.#addReferenced();
        }

        return selection;
    }

    /** The number of omitted rows by table: not permitted, or owned by an omitted row. */
    get omitted(): ReadonlyMap<string, number> {
        return new Map([...this.#omitted].map(([name, { size }]) => [name, size]));
    }

    /** The number of cleared references, whose rows are absent. */
    get cleared(): number {
        return [...this.#cleared.values()]
            .flatMap((rows) => [...rows.values()])
            .reduce((total, references) => total + references.length, 0);
    }

    /** Report whether a row is selected. */
    has(table: Table, row: Row): boolean {
        const name = table[TABLE].sqlName;
        const key = keyOf(table, row);

        return this.#roots === undefined
            ? this.#omitted.get(name)?.has(key) !== true
            : this.#rows.get(name)?.has(key) === true;
    }

    /** Read a selected row of the snapshot without its cleared references, or nothing. */
    async read(table: Table, row: Row): Promise<Row | undefined> {
        // find it by the key it is written with
        const written = (await this.#options.rewrite?.(table, row)) ?? row;
        if (!this.has(table, written)) {
            return undefined;
        }
        const cleared = this.#cleared.get(table[TABLE].sqlName)?.get(keyOf(table, written)) ?? [];
        const properties = cleared.flatMap((reference) => clearable(reference, table));

        return { ...row, ...Object.fromEntries(properties.map((property) => [property, null])) };
    }

    /** Write the snapshot with the selected rows alone. */
    async write(store: Pick<ContentStore, "read" | "fetch">): Promise<DatabaseSnapshot> {
        // write the tables with other rows than before
        const changed = [...this.#tables].flatMap(([name, table]) =>
            this.#roots !== undefined || this.#omitted.has(name) || this.#cleared.has(name)
                ? [table]
                : [],
        );

        return await DatabaseSnapshot.map(
            store,
            this.#options.snapshot,
            changed,
            async function* (this: DatabaseSelection, table: Table, batches: AsyncIterable<Row[]>) {
                for await (const rows of batches) {
                    const selected = await Promise.all(rows.map((row) => this.read(table, row)));
                    yield selected.filter((row) => row !== undefined);
                }
            }.bind(this),
            this.#environment,
        );
    }

    /** Read a table's rows of the snapshot as they are written, in pages. */
    async *#stored(table: Table): AsyncGenerator<readonly Row[]> {
        const { rewrite, snapshot, store } = this.#options;
        for await (const rows of DatabaseSnapshot.rows(store, snapshot, table, this.#environment)) {
            yield rewrite === undefined
                ? rows
                : await Promise.all(rows.map((row) => rewrite(table, row)));
        }
    }

    /** Read a table's present rows in pages, none for a file. */
    async *#present(table: Table): AsyncGenerator<readonly Row[]> {
        const { base, store } = this.#options;
        if (base !== undefined) {
            yield* DatabaseSnapshot.rows(store, base, table, this.#environment);
        }
    }

    /** Remove the next of some waiting tables, one without a waiting owner if any. */
    #ownerFirst(waiting: Set<string>): string {
        const name =
            [...waiting].find((each) =>
                this.#references.every(
                    ({ table, source, onDelete }) =>
                        source !== each ||
                        table === each ||
                        onDelete !== "cascade" ||
                        !waiting.has(table),
                ),
            ) ?? present([...waiting][0], "a waiting table");
        waiting.delete(name);

        return name;
    }

    /** Omit the rows that may not be selected, with the rows they own. */
    async #omitUnpermitted(): Promise<void> {
        // visit each table, and again those that reference a table with new omitted rows
        const waiting = new Set(this.#tables.keys());
        const visited = new Set<string>();
        while (waiting.size > 0) {
            const name = this.#ownerFirst(waiting);
            const isGrown = await this.#omitOwned(name, !visited.has(name));
            visited.add(name);
            for (const { table, source } of isGrown ? this.#references : []) {
                if (table === name) {
                    waiting.add(source);
                }
            }
        }
    }

    /** Omit rows of a table, and return whether there are new ones. */
    async #omitOwned(name: string, isFirst: boolean): Promise<boolean> {
        // list the references to omitted rows
        const table = present(this.#tables.get(name), `the table '${name}'`);
        const sources = this.#sources(name).filter((each) => this.#omittedTargets.has(each));
        if (!isFirst && sources.length === 0) {
            return false;
        }

        // omit a row that may not be selected, or whose owner is omitted
        let isGrown = false;
        for await (const rows of this.#stored(table)) {
            const permitted = isFirst ? await this.#permitted(table, rows) : null;
            for (const row of rows) {
                const key = keyOf(table, row);
                if (this.#omitted.get(name)?.has(key) === true) {
                    continue;
                }
                const without = sources.filter((reference) => {
                    const values = RowReference.source(reference, table, row);

                    return values !== undefined && this.#isOmitted([reference], values);
                });
                const isOwned = without.some((each) => clearable(each, table).length === 0);
                if (permitted?.has(row) === false || isOwned) {
                    this.#omit(table, row);
                    isGrown = true;
                } else {
                    without.forEach((reference) => this.#clear(name, key, reference));
                }
            }
        }

        return isGrown;
    }

    /** Clear a reference of a row. */
    #clear(name: string, key: string, reference: RowReference): void {
        // list the references of the row once
        const cleared = this.#cleared.get(name) ?? new Map<string, RowReference[]>();
        this.#cleared.set(name, cleared);
        const others = cleared.get(key) ?? [];
        if (!others.includes(reference)) {
            cleared.set(key, [...others, reference]);
        }
    }

    /** Select the rows that match the conditions, and the rows they own. */
    async #addOwned(roots: ReadonlyMap<string, (row: Row) => boolean>): Promise<void> {
        // visit each table with roots, and again those that reference a table with new rows
        const waiting = new Set(roots.keys());
        while (waiting.size > 0) {
            const name = this.#ownerFirst(waiting);
            const visited = present(this.#tables.get(name), `the table '${name}'`);
            const isGrown = await this.#addFrom(visited);

            // visit the tables with rows that the new ones own
            for (const { table, source, onDelete } of isGrown ? this.#references : []) {
                if (table === name && onDelete === "cascade") {
                    waiting.add(source);
                }
            }
        }
    }

    /** Select a table's rows, and return whether there are new ones. */
    async #addFrom(table: Table): Promise<boolean> {
        // list the references to its owners
        const name = table[TABLE].sqlName;
        const isRoot = this.#roots?.get(name);
        const owners = this.#references.filter(
            ({ source, onDelete }) => source === name && onDelete === "cascade",
        );
        const isOwned = (row: Row) =>
            owners.some((reference) => {
                const values = RowReference.source(reference, table, row);

                return values !== undefined && this.#targets.get(reference)?.has(values) === true;
            });

        // select the present rows with a selected owner, and list those that match
        let isGrown = false;
        const matching = new Set<string>();
        for await (const rows of this.#present(table)) {
            for (const row of rows) {
                if (isRoot?.(row) === true) {
                    matching.add(keyOf(table, row));
                }
                if (isOwned(row)) {
                    const isNew = this.#add(table, row, false, true);
                    isGrown ||= isNew;
                }
            }
        }

        // select the rows of the snapshot that match on either side, or with a selected owner
        for await (const rows of this.#stored(table)) {
            const permitted = await this.#permitted(table, rows);
            for (const row of rows) {
                const isMatching = isRoot?.(row) === true || matching.has(keyOf(table, row));
                if (!isMatching && !isOwned(row) && !this.has(table, row)) {
                    continue;
                } else if (permitted?.has(row) === false) {
                    this.#omit(table, row);
                } else {
                    const isNew = this.#add(table, row, true, !isMatching);
                    isGrown ||= isNew;
                }
            }
        }

        return isGrown;
    }

    /** Read which rows may be selected, null for all. */
    async #permitted(table: Table, rows: readonly Row[]): Promise<ReadonlySet<Row> | null> {
        return (await this.#options.permitted?.(table, rows)) ?? null;
    }

    /** Omit a row of the snapshot, with the values by which others reference it. */
    #omit(table: Table, row: Row): void {
        setOf(this.#omitted, table[TABLE].sqlName).add(keyOf(table, row));
        this.#omitTargets(table, row);
    }

    /** Omit the values by which others reference a row that may not be selected. */
    #omitTargets(table: Table, row: Row): void {
        for (const reference of this.#references) {
            const values =
                reference.table === table[TABLE].sqlName
                    ? RowReference.target(reference, table, row)
                    : undefined;
            if (values !== undefined) {
                setOf(this.#omittedTargets, reference).add(values);
            }
        }
    }

    /** Add a row, and return whether it is new. */
    #add(table: Table, row: Row, isStored: boolean, isOwned: boolean): boolean {
        // skip a selected row, unless the snapshot has its values
        const name = table[TABLE].sqlName;
        const key = keyOf(table, row);
        const rows = this.#rows.get(name) ?? new Map<string, SelectedRow>();
        this.#rows.set(name, rows);
        const known = rows.get(key);
        if (known !== undefined && (known.isStored || !isStored)) {
            if (!isOwned && known.isOwned) {
                rows.set(key, { ...known, isOwned });
            }

            return false;
        }

        // store what a row of the snapshot references, and what references the row
        const values = isStored
            ? this.#sources(name).map((each) => RowReference.source(each, table, row))
            : [];
        const targets = this.#dependents(name).map((reference) => {
            // share one string of about 70 bytes with the key, 70 MB for a million rows
            const target = RowReference.target(reference, table, row);
            if (target !== undefined) {
                setOf(this.#targets, reference).add(target === key ? key : target);
            }

            return target === key ? key : target;
        });
        rows.set(key, { isStored, isOwned, values, targets });

        return true;
    }

    /** List the references of a table's rows to others. */
    #sources(name: string): readonly RowReference[] {
        return this.#references.filter(({ source }) => source === name);
    }

    /** List the references of other rows to a table's. */
    #dependents(name: string): readonly RowReference[] {
        return this.#references.filter(({ table }) => table === name);
    }

    /** Select the referenced rows that are absent, and omit or clear what stays without. */
    async #addReferenced(): Promise<void> {
        let isChanged = true;
        while (isChanged) {
            // list the references of each row to rows without selection
            isChanged = false;
            const wanted = new Map<RowReference, Set<string>>();
            const open: OpenReference[] = [];
            for (const [table, rows] of this.#rows) {
                const alike = [
                    ...Map.groupBy(this.#sources(table).entries(), ([, each]) => columnsOf(each)),
                ];
                for (const [key, entry] of rows) {
                    for (const [, sources] of alike) {
                        // skip a reference to a selected row
                        const valued = sources.filter(
                            ([index]) => entry.values[index] !== undefined,
                        );
                        const [first] = valued;
                        const values = first === undefined ? undefined : entry.values[first[0]];
                        const references = valued.map(([, reference]) => reference);
                        if (
                            values === undefined ||
                            references.some((each) => this.#targets.get(each)?.has(values) === true)
                        ) {
                            continue;
                        }
                        references.forEach((each) => setOf(wanted, each).add(values));
                        open.push({ table, key, references, values });
                    }
                }
            }

            // find those that no present row has either
            const absent = new Map<RowReference, ReadonlySet<string>>();
            for (const [reference, values] of wanted) {
                absent.set(reference, await this.#absent(reference, values));
            }

            // select the row, clear the reference, or omit what has it
            const required = new Map<RowReference, Set<string>>();
            for (const each of open) {
                const { references, values } = each;
                const isOmitted = this.#isOmitted(references, values);
                if (
                    !isOmitted &&
                    !references.every((other) => absent.get(other)?.has(values) === true)
                ) {
                    continue;
                }
                const outcome = this.#resolve(each);
                isChanged ||= outcome !== "clear";
                if (outcome === "require") {
                    setOf(required, present(references[0], "a reference")).add(values);
                }
            }
            for (const [reference, values] of required) {
                await this.#addTargets(reference, values);
            }
        }
    }

    /** List the values of a reference that no present row has. */
    async #absent(
        reference: RowReference,
        values: ReadonlySet<string>,
    ): Promise<ReadonlySet<string>> {
        // remove those of present rows
        const absent = new Set(values);
        const table = present(this.#tables.get(reference.table), `the table '${reference.table}'`);
        for await (const rows of absent.size === 0 ? [] : this.#present(table)) {
            for (const row of rows) {
                const target = RowReference.target(reference, table, row);
                if (target !== undefined) {
                    absent.delete(target);
                }
            }
        }

        return absent;
    }

    /** Omit or clear a selected row that references an absent one, or require that one. */
    #resolve({
        table: name,
        key,
        references,
        values,
    }: OpenReference): "require" | "omit" | "clear" {
        // clear one that may be absent
        const reference = present(references[0], "a reference");
        const table = present(this.#tables.get(name), `the table '${name}'`);
        const isSelected = this.#rows.get(name)?.get(key)?.isOwned === false;
        const isOwned = references.some(({ onDelete }) => onDelete === "cascade");
        const isOmitted = this.#isOmitted(references, values);
        if ((isOmitted || !isOwned) && clearable(reference, table).length > 0) {
            this.#clear(name, key, reference);

            return "clear";
        }
        // omit a link without one of its two objects, and a row of an omitted owner
        const isLink = references.every(({ where }) => where.length > 0);
        if (isOmitted || (isOwned && !isSelected && isLink)) {
            this.#omitSelected(name, key);

            return "omit";
        }

        return "require";
    }

    /** Report whether a reference is to an omitted row. */
    #isOmitted(references: readonly RowReference[], values: string): boolean {
        return references.some((each) => this.#omittedTargets.get(each)?.has(values) === true);
    }

    /** Omit a selected row. */
    #omitSelected(name: string, key: string): void {
        // remove the values by which others reference it
        const { targets = [] } = this.#rows.get(name)?.get(key) ?? {};
        for (const [index, reference] of this.#dependents(name).entries()) {
            const target = targets[index];
            if (target !== undefined) {
                this.#targets.get(reference)?.delete(target);
                setOf(this.#omittedTargets, reference).add(target);
            }
        }
        this.#rows.get(name)?.delete(key);
        setOf(this.#omitted, name).add(key);
    }

    /** Select the rows of the snapshot that a reference is to, without the rows they own. */
    async #addTargets(reference: RowReference, values: ReadonlySet<string>): Promise<void> {
        // find them among the rows of each table that the columns reference
        const missing = new Set(values);
        const alike = this.#references.filter(
            (each) => each.source === reference.source && columnsOf(each) === columnsOf(reference),
        );
        for (const each of alike) {
            const table = present(this.#tables.get(each.table), `the table '${each.table}'`);
            for await (const rows of missing.size === 0 ? [] : this.#stored(table)) {
                // find the referenced ones, and which of them may be selected
                const found = rows.filter((row) => {
                    const target = RowReference.target(each, table, row);

                    return target !== undefined && missing.delete(target);
                });
                const permitted = found.length === 0 ? null : await this.#permitted(table, found);
                for (const row of found) {
                    if (permitted?.has(row) === false) {
                        this.#omitTargets(table, row);
                    } else {
                        this.#add(table, row, true, false);
                    }
                }
            }
        }

        // omit what references a row that the snapshot lacks
        for (const each of missing) {
            setOf(this.#omittedTargets, reference).add(each);
        }
    }
}

/** Write the columns of a reference, which several tables may have the row of. */
function columnsOf({ keys }: RowReference): string {
    return keys.map(({ column }) => column).join();
}

/** Write a row's key as text. */
function keyOf(table: Table, row: Row): string {
    return canonicalize(Key.tuple(table, row));
}

/** List the properties of a reference that may be null. */
function clearable({ keys }: RowReference, table: Table): string[] {
    return keys.flatMap(({ column }) => {
        const [property, { definition }] = propertyOf(table[TABLE], column);

        return definition.nullable ? [property] : [];
    });
}

/** Read the set of a key, adding an empty one. */
function setOf<Key>(sets: Map<Key, Set<string>>, key: Key): Set<string> {
    const found = sets.get(key) ?? new Set<string>();
    sets.set(key, found);

    return found;
}
