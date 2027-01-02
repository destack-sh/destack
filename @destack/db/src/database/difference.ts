import type { ContentStore } from "@destack/resource";
import { canonicalize, type JsonObject, present } from "@destack/schema";
import { DatabaseError } from "../error/error.ts";
import { describedKeys } from "../table/description.ts";
import { localState, readState, type TableState } from "../migration/state.ts";
import { Key } from "../query/key.ts";
import { Order } from "../query/order.ts";
import { sql } from "../sql/index.ts";
import type { Row } from "../table/row.ts";
import { TABLE, Table } from "../table/table.ts";
import type { DatabaseSelection } from "./selection.ts";
import type { DatabaseConnection } from "./connection.ts";
import { propertyOf, RowReference } from "./reference.ts";
import { type RowRewrite, DatabaseSnapshot, SnapshotPage } from "./snapshot.ts";

/** The most rows one statement writes: 1024 rows of about 500 B are 500 kB. */
const BATCH_ROWS = 1024;

/** What a difference lies between. */
export interface DatabaseDifferenceOptions {
    /** The rows it starts from. */
    readonly base: DatabaseSnapshot;
    /** The rows it ends with. */
    readonly snapshot: DatabaseSnapshot;
    /** The store with the pages of both. */
    readonly store: Pick<ContentStore, "read">;
    /** Rewrite each row to write, such as unwrapping its host-bound values. */
    readonly rewrite?: RowRewrite | undefined;
    /** The rows to compare, absent for all. */
    readonly selection?: DatabaseSelection | undefined;
    /** The columns that count and date changes, absent to write every column as it is. */
    readonly stamp?: Stamp | undefined;
}

/** The columns by which a table counts and dates its changes, written anew. */
interface Stamp {
    /** List the properties of those columns in a table. */
    readonly properties: (table: Table) => readonly string[];
    /** Write those columns of a wanted row, from the present one if there is one. */
    readonly write: (table: Table, row: Row, present: Row | undefined) => Row;
}

/** A row that separates two snapshots. */
export type RowDifference =
    /** A row that the wanted snapshot alone has. */
    | { readonly kind: "added"; readonly row: Row }
    /** A row with other values, and the one of the base. */
    | { readonly kind: "changed"; readonly row: Row; readonly base: Row }
    /** A row that moves to the trash, and the one of the base. */
    | { readonly kind: "trashed"; readonly row: Row; readonly base: Row }
    /** A row of the base that the wanted snapshot lacks. */
    | { readonly kind: "deleted"; readonly row: Row };

/** How many rows of a table separate two snapshots, by kind. */
export type RowDifferenceCount = Readonly<Record<RowDifference["kind"], number>>;

/** Change a row that a difference writes, or leave it out. */
type Change = (table: Table, difference: RowDifference) => RowDifference | undefined;

/** A row to write over a present one, with every column. */
interface ChangedRow {
    /** The row to write. */
    readonly row: Row;
    /** The properties that change. */
    readonly columns: readonly string[];
}

/** The changed rows of a table that rows of another one own. */
interface OwnedChange {
    /** The reference to the owners. */
    readonly reference: RowReference;
    /** The values of the owners that are not found yet. */
    readonly values: Set<string>;
    /** The values of the owners that no reference of the table has found. */
    readonly missing: Set<string>;
}

/** The added and deleted rows that those of a table reference, by the values they do it by. */
interface Owner {
    /** The reference to them. */
    readonly reference: RowReference;
    /** Whether they own the rows, which are deleted with them. */
    readonly isOwner: boolean;
    /** Whether they come back whenever they are missing, and their rows with them. */
    readonly isAppended: boolean;
    /** The values of the added ones. */
    readonly added: Set<string>;
    /** The values of the deleted ones. */
    readonly deleted: Set<string>;
    /** The values of rows that own an added one, and that no restore has. */
    readonly absent: Set<string>;
}

/**
 * What separates two snapshots: the rows added, changed and deleted.
 *
 * Its rows are read from the pages each time, so a million of them need no memory.
 */
export class DatabaseDifference {
    /** The tables by SQL name, encrypted values as stored. */
    readonly tables: ReadonlyMap<string, Table>;
    /** The database whose environment reads the pages. */
    readonly #database: DatabaseConnection;
    /** What the difference lies between. */
    readonly #options: DatabaseDifferenceOptions;
    /** The applied states of the database by table. */
    readonly #states: ReadonlyMap<string, TableState>;
    /** The rows of the base with the rewritten key of an added row, by table and key. */
    readonly #pairs: ReadonlyMap<string, ReadonlyMap<string, Row>>;
    /** The changes of the rows, in order. */
    readonly #changes: readonly Change[];

    /** Store what the rows are read from. */
    private constructor(
        tables: ReadonlyMap<string, Table>,
        database: DatabaseConnection,
        options: DatabaseDifferenceOptions,
        states: ReadonlyMap<string, TableState>,
        pairs: ReadonlyMap<string, ReadonlyMap<string, Row>>,
        changes: readonly Change[],
    ) {
        // set the tables and the changes
        this.tables = tables;
        this.#database = database;
        this.#options = options;
        this.#states = states;
        this.#pairs = pairs;
        this.#changes = changes;
    }

    /** Compare two snapshots, without a table that the wanted one lacks. */
    static async of(
        database: DatabaseConnection,
        declared: readonly Table[],
        options: DatabaseDifferenceOptions,
    ): Promise<DatabaseDifference> {
        // list the tables, and match added rows whose rewritten key the base has
        const tables = new Map<string, Table>();
        const pairs = new Map<string, ReadonlyMap<string, Row>>();
        for (const { [TABLE]: definition } of declared) {
            const { sqlName, ciphertext } = definition;
            if (options.snapshot.tables[sqlName] !== undefined) {
                tables.set(sqlName, ciphertext);
                pairs.set(sqlName, await pairsOf(database, ciphertext, options));
            }
        }

        // read the applied states, whose references order the writes
        const applied = await readState(database);
        const states = new Map(
            applied.map(({ state }) => {
                const local = localState(state, database.state.namespace);

                return [local.table.name, local] as const;
            }),
        );

        return new DatabaseDifference(tables, database, options, states, pairs, []);
    }

    /** Read the rows of a table as they are written, or those alone that one snapshot has. */
    async *rows(table: Table, isOneSided = false): AsyncGenerator<RowDifference> {
        // read the rows with their rewritten values
        const { rewrite, stamp } = this.#options;
        const pairs = this.#pairs.get(table[TABLE].sqlName);
        for await (const each of merge(this.#database, table, this.#options, isOneSided)) {
            const { kind } = each;
            const row =
                kind === "deleted" ? each.row : ((await rewrite?.(table, each.row)) ?? each.row);
            const other = kind === "changed" ? undefined : pairs?.get(keyOf(table, row));
            let written: RowDifference | undefined = { ...each, row };

            // change a row whose rewritten key the base has
            if (other !== undefined) {
                written =
                    kind === "deleted" || isUnchanged(table, row, other, stamp)
                        ? undefined
                        : { kind: "changed", row, base: other };
            }

            // change it in order
            for (const change of this.#changes) {
                written = written === undefined ? undefined : change(table, written);
            }
            if (written !== undefined) {
                yield written;
            }
        }
    }

    /** Count the rows of a table as they are written. */
    async count(table: Table): Promise<RowDifferenceCount> {
        const count = { added: 0, changed: 0, trashed: 0, deleted: 0 };
        for await (const { kind } of this.rows(table)) {
            count[kind] += 1;
        }

        return count;
    }

    /**
     * Count the rows of every table as they are written.
     *
     * A row of a table that is no object counts as a change of the row that owns it alone.
     */
    async counts(
        isObject: (table: Table) => boolean,
        parents: readonly RowReference[] = [],
        observe?: (table: Table, difference: RowDifference) => void,
    ): Promise<ReadonlyMap<string, RowDifferenceCount>> {
        // count the rows of a table before those that own them
        const owners = [...this.#ownerships(), ...parents];
        const owned = new Map<string, OwnedChange[]>();
        const unowned = new Map<string, Set<string>>();
        const counts = new Map<string, RowDifferenceCount>();
        for (const name of this.#dependentsFirst(parents)) {
            const table = present(this.tables.get(name), `the table '${name}'`);
            const changed = owned.get(name) ?? [];
            const missing = new Set<string>();
            const own = isObject(table)
                ? []
                : owners
                      .filter(({ source, table: owner }) => source === name && owner !== name)
                      .map((reference) => ({ reference, values: new Set<string>(), missing }));
            const count = { added: 0, changed: 0, trashed: 0, deleted: 0 };
            for await (const each of this.rows(table)) {
                // find the rows that own it
                observe?.(table, each);
                const owning = own.flatMap(({ reference, values }) => {
                    const value = RowReference.source(reference, table, each.row);

                    return value === undefined ? [] : [{ value, values }];
                });
                for (const { value, values } of owning) {
                    values.add(value);
                    missing.add(value);
                }

                // count it without one, and once if rows that it owns changed too
                count[each.kind] += owning.length === 0 ? 1 : 0;
                changed.forEach((other) => isOwner(other, table, each.row));
            }

            // count the present rows of which only an owned one changed
            count.changed += await this.#countPresent(table, changed, observe);
            counts.set(name, count);
            unowned.set(name, missing);
            for (const each of own.filter((other) => other.values.size > 0)) {
                const { table: owner } = each.reference;
                owned.set(owner, [...(owned.get(owner) ?? []), each]);
            }
        }

        // count the rows whose owner neither side has as their own table's
        return new Map(
            [...counts].map(([name, count]) => [
                name,
                { ...count, changed: count.changed + (unowned.get(name)?.size ?? 0) },
            ]),
        );
    }

    /** Count the rows of the base of which only an owned one changed. */
    async #countPresent(
        table: Table,
        changed: readonly OwnedChange[],
        observe?: (table: Table, difference: RowDifference) => void,
    ): Promise<number> {
        // read the rows only for a value
        const { base, store } = this.#options;
        const { environment } = this.#database.state;
        let total = 0;
        if (changed.every(({ values }) => values.size === 0)) {
            return total;
        }
        for await (const rows of DatabaseSnapshot.rows(store, base, table, environment)) {
            // leave the changes below a row in the trash to their own tables
            const owners = rows
                .filter((row) => (row["deletedAt"] ?? null) === null)
                .filter((row) => changed.filter((each) => isOwner(each, table, row)).length > 0);
            owners.forEach((row) => observe?.(table, { kind: "changed", row, base: row }));
            total += owners.length;
        }

        return total;
    }

    /** Read the deleted rows of a table, without reading one that has none. */
    async *#deleted(table: Table): AsyncGenerator<Row> {
        // compare the pages alone first
        const { base, snapshot } = this.#options;
        const { sqlName } = table[TABLE];
        const same = new Set(snapshot.tables[sqlName]?.map(({ rows }) => rows));
        if ((base.tables[sqlName] ?? []).every(({ rows }) => same.has(rows))) {
            return;
        }

        // read the rows
        for await (const { kind, row } of this.rows(table, true)) {
            if (kind === "deleted") {
                yield row;
            }
        }
    }

    /** Match the added rows of a table with the deleted ones that have the same unique values. */
    async matches(table: Table): Promise<(readonly [Row, Row])[]> {
        // read the deleted rows by their unique values
        const keys = this.#uniqueKeys(table);
        if (keys.length === 0) {
            return [];
        }
        const others = keys.map(() => new Map<string, Row>());
        for await (const row of this.#deleted(table)) {
            for (const [index, value] of uniqueValues(keys, row)) {
                others[index]?.set(value, row);
            }
        }

        // find those that an added row has the values of
        const matches: (readonly [Row, Row])[] = [];
        for await (const { kind, row } of others.every(({ size }) => size === 0)
            ? []
            : this.rows(table)) {
            for (const [index, value] of kind === "added" ? uniqueValues(keys, row) : []) {
                const other = others[index]?.get(value);
                if (other !== undefined) {
                    matches.push([row, other]);
                }
            }
        }

        return matches;
    }

    /** List the properties of each unique key that a table has beside its primary one. */
    #uniqueKeys(table: Table): string[][] {
        // find the property of each column
        const { sqlName, entries } = table[TABLE];
        const properties = new Map(
            entries.map(([property, { definition }]) => [definition.name, property]),
        );
        const { table: described } = present(
            this.#states.get(sqlName),
            `the state of '${sqlName}'`,
        );

        return describedKeys(described).map((names) =>
            names.map((name) => present(properties.get(name), `the property of '${name}'`)),
        );
    }

    /** Change the rows that the difference writes. */
    map(change: Change): DatabaseDifference {
        return new DatabaseDifference(
            this.tables,
            this.#database,
            this.#options,
            this.#states,
            this.#pairs,
            [...this.#changes, change],
        );
    }

    /**
     * Leave out the changes that a restore does not make in a table, by the table's rule.
     *
     * A row in the trash stays, as the caller has moved it there.
     */
    async restrict({
        isHistoryAbsent,
        isAdded = () => false,
        isDeleted = () => false,
    }: {
        /** Whether the base lacks the history of the snapshot. */
        readonly isHistoryAbsent: boolean;
        /** Whether to add the rows of a table even if no owner is added, false by default. */
        readonly isAdded?: (table: Table) => boolean;
        /** Whether to delete the rows of a table even if their owners stay, false by default. */
        readonly isDeleted?: (table: Table) => boolean;
    }): Promise<DatabaseDifference> {
        // read the owners before the rows they own
        const states = [...this.#states.values()];
        const keys = RowReference.foreignKeys(states).map((key) => ({
            reference: key,
            isAppended: this.tables.get(key.table)?.[TABLE].restore === "missing",
        }));
        const dependents = RowReference.dependents(states).map((reference) => ({
            reference,
            isAppended: false,
        }));
        const owners = Map.groupBy(
            [...keys, ...dependents].map(({ reference, isAppended }): Owner => ({
                reference,
                isOwner: reference.onDelete === "cascade",
                isAppended,
                added: new Set(),
                deleted: new Set(),
                absent: new Set(),
            })),
            ({ reference }) => reference.source,
        );
        const restricted = this.map((table, each) =>
            isRestricted(table) &&
            ((each.kind === "added" && isAdded(table)) ||
                (each.kind === "deleted" && isDeleted(table)))
                ? each
                : restrictRow(table, each, owners.get(table[TABLE].sqlName) ?? [], isHistoryAbsent),
        );
        for (const name of this.#ownersFirst()) {
            // find the owners that the restore neither has nor adds
            const table = present(this.tables.get(name), `the table '${name}'`);
            if (isRestricted(table)) {
                await this.#readAbsent(table, owners.get(name) ?? []);
            }

            // read the values by which rows of other tables reference the added and deleted ones
            const referencing = [...owners.values()].flat().filter(({ reference }) => {
                const source = this.tables.get(reference.source);

                return reference.table === name && source !== undefined && isRestricted(source);
            });
            for await (const { kind, row } of referencing.length === 0
                ? []
                : restricted.rows(table, true)) {
                if (kind === "changed" || kind === "trashed") {
                    continue;
                }
                for (const owner of referencing) {
                    const target = RowReference.target(owner.reference, table, row);
                    if (target !== undefined) {
                        owner[kind].add(target);
                    }
                }
            }
        }

        return restricted;
    }

    /** Find the owners of added rows that the base lacks and the difference does not add. */
    async #readAbsent(table: Table, owners: readonly Owner[]): Promise<void> {
        // list the other owners of each row with an added one
        const owning = owners.filter((owner) => owner.isOwner);
        const isAlone = owning.every(({ isAppended }) => isAppended);
        const isRead = owning.length > (isAlone ? 0 : 1);
        for await (const { kind, row } of isRead ? this.rows(table, true) : []) {
            const valued = owning.flatMap((owner) => {
                const value = RowReference.source(owner.reference, table, row);

                return kind !== "added" || value === undefined ? [] : [{ owner, value }];
            });
            const others = valued.filter(({ owner, value }) => !owner.added.has(value));
            for (const { owner, value } of isAlone || others.length < valued.length ? others : []) {
                owner.absent.add(value);
            }
        }

        // remove those of the base
        const { base, store } = this.#options;
        const { environment } = this.#database.state;
        for (const { reference, absent } of owning) {
            const owner = this.tables.get(reference.table);
            if (owner === undefined || absent.size === 0) {
                continue;
            }
            for await (const rows of DatabaseSnapshot.rows(store, base, owner, environment)) {
                for (const row of rows) {
                    absent.delete(RowReference.target(reference, owner, row) ?? "");
                }
            }
        }
    }

    /** List the tables, each after those that own its rows, refusing a circle of owned ones. */
    #ownersFirst(): readonly string[] {
        // a restore writes every row of an "all" table, so its own circles need no order
        const references = this.#ownerships().filter(({ source }) => {
            const table = this.tables.get(source);

            return table !== undefined && isRestricted(table);
        });
        const names: string[] = [];
        const visit = (name: string, path: readonly string[]) => {
            if (path.includes(name)) {
                throw new TypeError(
                    `table '${name}' is invalid: owns itself, so no restore can order its rows`,
                );
            } else if (names.includes(name)) {
                return;
            }
            for (const { table } of references.filter(({ source }) => source === name)) {
                visit(table, [...path, name]);
            }
            names.push(name);
        };
        [...this.tables.keys()].forEach((name) => {
            visit(name, []);
        });

        return names.filter((name) => this.tables.has(name));
    }

    /** List the references between the tables of the database. */
    #references(): readonly RowReference[] {
        const states = [...this.#states.values()];

        return [...RowReference.foreignKeys(states), ...RowReference.dependents(states)];
    }

    /** List the references of rows that are deleted with the row they reference. */
    #ownerships(): readonly RowReference[] {
        return this.#references().filter(({ onDelete }) => onDelete === "cascade");
    }

    /** Move deleted rows to the trash where a caller can, with the rows they own. */
    async trash(move: (table: Table, row: Row) => Row | undefined): Promise<DatabaseDifference> {
        // find the owners of each deleted row
        const owners = this.#ownerships();
        const owned = new Map(owners.map((each) => [each, new Map<string, string>()]));
        const sources = new Map<string, Map<string, (string | undefined)[]>>();
        const trashed = new Map<string, Set<string>>();
        for (const [name, table] of this.tables) {
            // read the keys of the deleted rows, and the values by which they reference each other
            const keys = this.#uniqueKeys(table);
            const unique = keys.map(() => new Map<string, string>());
            const moved = new Set<string>();
            const values = new Map<string, (string | undefined)[]>();
            for await (const row of this.#deleted(table)) {
                const key = keyOf(table, row);
                if (move(table, row) !== undefined) {
                    moved.add(key);
                    for (const [index, value] of uniqueValues(keys, row)) {
                        unique[index]?.set(value, key);
                    }
                }
                for (const reference of owners.filter((each) => each.table === name)) {
                    const target = RowReference.target(reference, table, row);
                    if (target !== undefined) {
                        owned.get(reference)?.set(target, key);
                    }
                }
                const own = owners.filter(({ source }) => source === name);
                values.set(
                    key,
                    own.map((reference) => RowReference.source(reference, table, row)),
                );
            }
            sources.set(name, values);
            trashed.set(name, moved);

            // delete a row whose unique values a wanted row needs
            for await (const { kind, row } of unique.every(({ size }) => size === 0)
                ? []
                : this.rows(table)) {
                for (const [index, value] of kind === "deleted" ? [] : uniqueValues(keys, row)) {
                    moved.delete(unique[index]?.get(value) ?? "");
                }
            }
        }

        // leave a row with its owner in the trash, which comes back from there with all its rows
        const left = new Map([...trashed].map(([name, keys]) => [name, new Set(keys)]));
        const visited = new Map([...sources.keys()].map((name) => [name, new Set<string>()]));
        const isLeft = (name: string, key: string): boolean => {
            // read the decision made before, and delete rows that own each other in a circle
            if (left.get(name)?.has(key) === true || visited.get(name)?.has(key) === true) {
                return left.get(name)?.has(key) === true;
            }
            visited.get(name)?.add(key);

            // decide on its owners first
            const own = owners.filter(({ source }) => source === name);
            const decisions = own.flatMap((reference, index) => {
                const value = sources.get(name)?.get(key)?.[index];
                const owner = value === undefined ? undefined : owned.get(reference)?.get(value);

                return owner === undefined ? [] : [isLeft(reference.table, owner)];
            });
            const decision = decisions.length > 0 && decisions.every(Boolean);
            if (decision) {
                left.get(name)?.add(key);
            }

            return decision;
        };
        for (const [name, keys] of sources) {
            [...keys.keys()].forEach((key) => isLeft(name, key));
        }

        return this.map((table, each) => {
            // leave the rows that stay deleted, and all others
            const key = each.kind === "deleted" ? keyOf(table, each.row) : undefined;
            const name = table[TABLE].sqlName;
            if (key === undefined || left.get(name)?.has(key) !== true) {
                return each;
            }

            // write a row in the trash, unless it is there or its owner is
            const row = trashed.get(name)?.has(key) === true ? move(table, each.row) : undefined;

            return row === undefined || row === each.row
                ? undefined
                : { kind: "trashed", row, base: each.row };
        });
    }

    /** Write the difference in a transaction, whatever rows the database has. */
    async write(database: DatabaseConnection): Promise<void> {
        // update the rows that are here, some with free values in unique columns
        const { stamp } = this.#options;
        const blocked: { readonly table: Table; readonly row: Row }[] = [];
        const deleted = new Map<string, Row[]>();
        const absent = new Map<string, Set<string>>();
        for (const [name, table] of this.tables) {
            const deletedKeys: Row[] = [];
            const stamped = stamp?.properties(table) ?? [];
            const missing = new Set<string>();
            for await (const batch of batchesOf(this.rows(table))) {
                // list the deleted rows
                await this.#queue(database, table, batch);
                deletedKeys.push(
                    ...batch.flatMap(({ kind, row }) =>
                        kind === "deleted" ? [Key.of(table, row)] : [],
                    ),
                );

                // find the rows that are here
                const wanted = batch.flatMap(({ kind, row }) => (kind === "deleted" ? [] : [row]));
                const rows = await this.#referencing(database, table, wanted);
                const found = await database.get(table, rows);
                const current = new Map(found.map((row) => [keyOf(table, row), row]));

                // update those that differ, and list the others
                const differing: ChangedRow[] = [];
                for (const row of rows) {
                    const key = keyOf(table, row);
                    const other = current.get(key);
                    if (other === undefined) {
                        missing.add(key);
                        continue;
                    }
                    const columns = changedOf(table, row, other);
                    if (columns.some((property) => !stamped.includes(property))) {
                        const next = { ...other, ...(stamp?.write(table, row, other) ?? row) };
                        const dated = stamped.filter(
                            (property) => !Object.is(next[property], other[property]),
                        );
                        const written = new Set([
                            ...columns.filter((property) => !stamped.includes(property)),
                            ...dated,
                        ]);
                        differing.push({ row: next, columns: [...written].toSorted() });
                    }
                }
                blocked.push(...(await this.#update(database, table, differing, blocked.length)));
            }
            deleted.set(name, deletedKeys);
            absent.set(name, missing);
        }

        // delete rows after those that reference them
        for (const name of this.#dependentsFirst()) {
            const table = present(this.tables.get(name), `the table '${name}'`);
            for await (const rows of batchesOf(deleted.get(name) ?? [])) {
                await database.remove(table, rows);
            }
        }

        // write the unique values that are free now
        for (const { table, row } of blocked) {
            await setRow(database, table, row);
        }

        // insert the rows that are absent
        for (const [name, table] of this.tables) {
            const missing = absent.get(name) ?? new Set();
            for await (const batch of batchesOf(missing.size === 0 ? [] : this.rows(table))) {
                const wanted = batch.flatMap(({ kind, row }) =>
                    kind === "deleted" || !missing.has(keyOf(table, row)) ? [] : [row],
                );
                const rows = await this.#referencing(database, table, wanted);
                if (rows.length > 0) {
                    const stamped = rows.map((row) => stamp?.write(table, row, undefined) ?? row);
                    await database.insert(table).values(stamped);
                }
            }
        }
    }

    /** Queue the names of rows that are unique across databases, as a new index does. */
    async #queue(
        database: DatabaseConnection,
        table: Table,
        batch: readonly RowDifference[],
    ): Promise<void> {
        for (const { name, id, scope, outbox } of table[TABLE].globalIndexes) {
            const queued = batch.map(
                ({ row }) =>
                    sql`(${`index:${name}`}, ${row[id]}, ${row[scope]}, ${row[scope]}, ${name}, 0)`,
            );
            await database.run(
                sql`INSERT INTO ${sql.relation(outbox)} (request_id, object_id, object_scope, owner, "index", expires_at) VALUES ${sql.join(queued, sql.raw(", "))} ON CONFLICT DO NOTHING`,
            );
        }
    }

    /** Empty the references of rows to absent rows of tables that stay in their space. */
    async #referencing(
        database: DatabaseConnection,
        table: Table,
        rows: readonly Row[],
    ): Promise<readonly Row[]> {
        // visit each foreign key
        const state = this.#states.get(table[TABLE].sqlName);
        let written = rows;
        for (const reference of RowReference.foreignKeys(state === undefined ? [] : [state])) {
            // skip a table whose rows a restore writes
            const target = this.#states.get(reference.table);
            const valued = written.map((row) => RowReference.source(reference, table, row));
            const values = new Set(valued.filter((value) => value !== undefined));
            if (target?.restore !== "owned" || values.size === 0) {
                continue;
            }

            // read the rows that are here
            const other = Table.describe(target);
            const names = reference.keys.map(({ references }) => references);
            const targets = await database
                .select()
                .from(other)
                .where(RowReference.matching(other, names, [...values], database.dialect));
            const found = new Set(targets.map((row) => RowReference.target(reference, other, row)));

            // empty the columns that may be
            const emptied = Object.fromEntries(
                reference.keys
                    .map(({ column }) => propertyOf(table[TABLE], column))
                    .filter(([, { definition }]) => definition.nullable)
                    .map(([property]) => [property, null]),
            );
            written = written.map((row, index) => {
                const value = valued[index];

                return value === undefined || found.has(value) ? row : { ...row, ...emptied };
            });
        }

        return written;
    }

    /** Update some rows, and return those whose unique values other rows still have. */
    async #update(
        database: DatabaseConnection,
        table: Table,
        rows: readonly ChangedRow[],
        count: number,
    ): Promise<{ readonly table: Table; readonly row: Row }[]> {
        // update them together
        if (rows.length === 0 || (await isWritten(database, table, rows))) {
            return [];
        }

        // else one by one, with free values where others have its own
        const blocked: { readonly table: Table; readonly row: Row }[] = [];
        for (const each of rows) {
            const { row } = each;
            if (!(await isWritten(database, table, [each]))) {
                const { environment } = database.state;
                const number = count + blocked.length + 1;
                const placeholders = this.#uniqueKeys(table).flatMap((columns) =>
                    Object.entries(Key.placeholder(table, columns, number, environment)),
                );
                await setRow(database, table, { ...row, ...Object.fromEntries(placeholders) });
                blocked.push({ table, row });
            }
        }

        return blocked;
    }

    /** List the tables, each after those that reference it. */
    #dependentsFirst(parents: readonly RowReference[] = []): ReadonlySet<string> {
        // visit the tables that reference a table before it, a circle in any order
        const references = [...this.#references(), ...parents];
        const visited = new Set<string>();
        const ordered = new Set<string>();
        const visit = (name: string) => {
            if (visited.has(name)) {
                return;
            }
            visited.add(name);
            references
                .filter(({ table }) => table === name)
                .forEach(({ source }) => {
                    visit(source);
                });
            if (this.tables.has(name)) {
                ordered.add(name);
            }
        };
        [...this.tables.keys()].forEach(visit);

        return ordered;
    }
}

/** Report whether a row owns changed ones, and remove it from those not found yet. */
function isOwner({ reference, values, missing }: OwnedChange, table: Table, row: Row): boolean {
    const value = RowReference.target(reference, table, row) ?? "";
    missing.delete(value);

    return values.delete(value);
}

/** Write a row's key as text. */
function keyOf(table: Table, row: Row): string {
    return canonicalize(Key.tuple(table, row));
}

/** Read the rows of the base by the rewritten key of each added row that has one of them. */
async function pairsOf(
    database: DatabaseConnection,
    table: Table,
    options: DatabaseDifferenceOptions,
): Promise<ReadonlyMap<string, Row>> {
    // list the added keys that the rewrite changes
    const { rewrite } = options;
    const keys = new Set<string>();
    for await (const { kind, row } of rewrite === undefined
        ? []
        : merge(database, table, options, true)) {
        const written = kind === "added" ? ((await rewrite?.(table, row)) ?? row) : row;
        const key = keyOf(table, written);
        if (written !== row && key !== keyOf(table, row)) {
            keys.add(key);
        }
    }

    // read the deleted rows that have them
    const found = new Map<string, Row>();
    for await (const { kind, row } of keys.size === 0
        ? []
        : merge(database, table, options, true)) {
        const key = keyOf(table, row);
        if (kind === "deleted" && keys.has(key)) {
            found.set(key, row);
        }
    }

    return found;
}

/** Report whether a restore adds and deletes the rows of a table with the rows that own them. */
function isRestricted({ [TABLE]: { restore } }: Table): boolean {
    return restore === "missing" || restore === "owned";
}

/** Restrict a row to what a restore writes in its table, by the table's rule. */
function restrictRow(
    table: Table,
    difference: RowDifference,
    owners: readonly Owner[],
    isHistoryAbsent: boolean,
): RowDifference | undefined {
    // write each row of a table that a restore makes equal
    const { kind, row } = difference;
    const { restore, columns } = table[TABLE];
    if (restore === "all") {
        return difference;
    }
    // write history into a database without any
    else if (restore === "none" || restore === "history") {
        return restore === "history" && kind === "added" && isHistoryAbsent
            ? difference
            : undefined;
    }
    // move a row to the trash as the caller does
    else if (kind === "trashed") {
        return difference;
    }
    // cancel a removal, and leave every other change
    else if (kind === "changed") {
        const isRemoved =
            columns["deletedAt"] !== undefined && difference.base["deletedAt"] !== null;

        return isRemoved && row["deletedAt"] === null
            ? { ...difference, row: { ...Key.of(table, row), deletedAt: null } }
            : undefined;
    }

    // delete a row that references a deleted one
    const valued = owners.flatMap((owner) => {
        const value = RowReference.source(owner.reference, table, row);

        return value === undefined ? [] : [{ ...owner, value }];
    });
    if (kind === "deleted") {
        return valued.some(({ deleted, value }) => deleted.has(value)) ? difference : undefined;
    }

    // add a row with an added owner, and one that no object owns, unless an owner is absent
    const owning = valued.filter((owner) => owner.isOwner);
    const isOwned = owning.some(({ added, value }) => added.has(value));
    const isAlone =
        restore === "missing" && owners.every((owner) => !owner.isOwner || owner.isAppended);
    const isAbsent = owning.some(
        ({ absent, deleted, value }) => absent.has(value) || deleted.has(value),
    );

    return (isOwned || isAlone) && !isAbsent ? difference : undefined;
}

/** Write the values of each unique key that a row has any of, with the position of the key. */
function uniqueValues(keys: readonly string[][], row: Row): (readonly [number, string])[] {
    return keys.flatMap((properties, index) =>
        properties.every((property) => row[property] === null)
            ? []
            : [[index, canonicalize(properties.map((each) => row[each] ?? null))] as const],
    );
}

/** A row of a snapshot, decoded once it separates two of them. */
interface StoredRow {
    /** The key. */
    readonly key: Row;
    /** The row in JSON form. */
    readonly encoded: JsonObject;
    /** The selected values of the row, absent without a selection. */
    readonly selected?: Row;
}

/** Merge a table's rows of two snapshots in key order, without the pages that both have. */
async function* merge(
    database: DatabaseConnection,
    table: Table,
    { base: from, snapshot, store, selection, stamp }: DatabaseDifferenceOptions,
    isOneSided: boolean,
): AsyncGenerator<RowDifference> {
    // list the pages of the table
    const { sqlName, key: names } = table[TABLE];
    const base = from.tables[sqlName] ?? [];
    const wanted = snapshot.tables[sqlName] ?? [];
    const { environment } = database.state;

    // read the selected rows of the pages that only one of both has at its edition
    const isSameEdition = from.editions[sqlName] === snapshot.editions[sqlName];
    const rowsOf = async function* (
        source: DatabaseSnapshot,
        pages: readonly SnapshotPage[],
        others: readonly SnapshotPage[],
        select: (row: Row) => Promise<Row | undefined>,
    ): AsyncGenerator<StoredRow> {
        const same = new Set(isSameEdition ? others.map((page) => page.rows) : []);
        const read = pages.filter((each) => !same.has(each.rows));
        for await (const rows of DatabaseSnapshot.encoded(
            store,
            source,
            table,
            environment,
            read,
        )) {
            for (const encoded of rows) {
                const entries = names.map((name) => [name, encoded[name] ?? null] as const);
                const key = Table.decode(table, Object.fromEntries(entries));
                if (selection === undefined) {
                    yield { key, encoded };
                    continue;
                }
                const selected = await select(Table.decode(table, encoded));
                if (selected !== undefined) {
                    yield { key, encoded, selected };
                }
            }
        }
    };
    const lefts = rowsOf(from, base, wanted, async (row) =>
        selection?.has(table, row) === false ? undefined : row,
    );
    const rights = rowsOf(snapshot, wanted, base, async (row) => await selection?.read(table, row));
    const decode = ({ encoded, selected }: StoredRow) => selected ?? Table.decode(table, encoded);

    // yield the row with the lower key, or both rows of one key
    const stamped = stamp?.properties(table) ?? [];
    const compare = Order.comparator(Order.complete([], table), table);
    let left = await lefts.next();
    let right = await rights.next();
    while (left.done !== true || right.done !== true) {
        const order =
            left.done === true
                ? 1
                : right.done === true
                  ? -1
                  : compare(left.value.key, right.value.key);
        if (left.done !== true && order < 0) {
            yield { kind: "deleted", row: decode(left.value) };
        } else if (right.done !== true && order > 0) {
            yield { kind: "added", row: decode(right.value) };
        } else if (left.done !== true && right.done !== true && !isOneSided) {
            const [wantedRow, other] = [right.value, left.value];
            const isSame =
                wantedRow.selected === undefined
                    ? isStoredEqual(wantedRow.encoded, other.encoded, stamped)
                    : isUnchanged(table, wantedRow.selected, decode(other), stamp);
            if (!isSame) {
                yield { kind: "changed", row: decode(wantedRow), base: decode(other) };
            }
        }

        // read on in the snapshots whose row is done
        left = order <= 0 ? await lefts.next() : left;
        right = order >= 0 ? await rights.next() : right;
    }
}

/** Report whether a present row has every value of a wanted one, which may lack columns. */
function isUnchanged(table: Table, wanted: Row, current: Row, stamp: Stamp | undefined): boolean {
    // compare the columns that both have, without those that count and date changes
    const stamped = stamp?.properties(table) ?? [];

    return Object.keys(wanted).every(
        (property) =>
            wanted[property] === undefined ||
            stamped.includes(property) ||
            isEqual(table, property, wanted, current),
    );
}

/** Report whether a stored row has every value of a wanted one, both in canonical JSON. */
function isStoredEqual(
    wanted: JsonObject,
    current: JsonObject,
    stamped: readonly string[],
): boolean {
    return Object.keys(wanted).every((property) => {
        const value = wanted[property] ?? null;
        const other = current[property] ?? null;

        return (
            value === other ||
            stamped.includes(property) ||
            JSON.stringify(value) === JSON.stringify(other)
        );
    });
}

/** Report whether two rows store the same value of a column. */
function isEqual(table: Table, property: string, row: Row, other: Row): boolean {
    const valueOf = ({ [property]: value = null }: Row) =>
        canonicalize(table[TABLE].encode({ [property]: value })[property] ?? null);

    return row[property] === other[property] || valueOf(row) === valueOf(other);
}

/** Set some rows in a savepoint, and return whether their unique values were free. */
async function isWritten(
    database: DatabaseConnection,
    table: Table,
    rows: readonly ChangedRow[],
): Promise<boolean> {
    // group them by the columns that change
    const groups = Map.groupBy(rows, ({ columns }) => columns.join());
    try {
        await database.transaction(async (savepoint) => {
            for (const [names, group] of groups) {
                await setColumns(savepoint, table, names.split(","), group);
            }
        });

        return true;
    } catch (error) {
        if (DatabaseError.is(error, "ROW_EXISTS")) {
            return false;
        }
        throw error;
    }
}

/** List the properties outside the key whose values a row changes. */
function changedOf(table: Table, row: Row, base: Row): string[] {
    const { key, entries } = table[TABLE];

    return entries.flatMap(([property, { definition }]) =>
        key.includes(property) ||
        definition.generated !== undefined ||
        row[property] === undefined ||
        isEqual(table, property, row, base)
            ? []
            : [property],
    );
}

/** Set the same columns of some present rows. */
async function setColumns(
    database: DatabaseConnection,
    table: Table,
    properties: readonly string[],
    rows: readonly ChangedRow[],
): Promise<void> {
    // update each row alone where the database retires the blobs of its old value
    const { columns, entries, key } = table[TABLE];
    if (properties.some((property) => columns[property]?.definition.blob !== undefined)) {
        for (const { row } of rows) {
            const values = Object.fromEntries(properties.map((name) => [name, row[name]]));
            await database.update(table).set(values).where(Key.match(table, row));
        }

        return;
    }

    // update the others in one statement
    const written = entries.filter(([, { definition }]) => definition.generated === undefined);
    const target = key.map((name) => table[TABLE].column(name));
    const set = Object.fromEntries(
        properties.map((name) => [
            name,
            sql`excluded.${sql.identifier(table[TABLE].column(name).definition.name)}`,
        ]),
    );
    await database
        .insert(table)
        .values(
            rows.map(({ row }) => Object.fromEntries(written.map(([name]) => [name, row[name]]))),
        )
        .onConflictDoUpdate({ target, set });
}

/** Set the columns of a present row that a wanted one has values of. */
async function setRow(database: DatabaseConnection, table: Table, row: Row): Promise<void> {
    const { key, entries } = table[TABLE];
    const values = entries.flatMap(([property, { definition }]) =>
        key.includes(property) || definition.generated !== undefined || row[property] === undefined
            ? []
            : [[property, row[property]] as const],
    );
    await database.update(table).set(Object.fromEntries(values)).where(Key.match(table, row));
}

/** Gather rows into batches, by default of one statement. */
export async function* batchesOf<Item>(
    rows: Iterable<Item> | AsyncIterable<Item>,
    size = BATCH_ROWS,
): AsyncGenerator<readonly Item[]> {
    // end a batch at its most rows
    let batch: Item[] = [];
    for await (const row of rows) {
        batch.push(row);
        if (batch.length === size) {
            yield batch;
            batch = [];
        }
    }

    // end the last batch
    if (batch.length > 0) {
        yield batch;
    }
}
