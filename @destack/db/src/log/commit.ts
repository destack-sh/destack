import { JsonValue, nth, canonicalize, present } from "@destack/schema";
import type { DatabaseConnection } from "../database/connection.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { elementValue, jsonElements, jsonOf, Statement } from "../query/statement.ts";
import { ColumnCipher, ENCRYPTED_DIALECT } from "../database/encryption.ts";
import { sql, type SQL } from "../sql/index.ts";
import { PreparedQuery } from "../query/prepared.ts";
import { Column } from "../table/column.ts";
import { DatabaseError } from "../error/error.ts";
import { Failure } from "@destack/error";
import { type Comparable, Condition, Scalar } from "../query/condition.ts";
import { Key } from "../query/key.ts";
import { Namespace } from "../query/namespace.ts";
import { JsonKey } from "../query/json.ts";
import { Predicate } from "../query/predicate.ts";
import { Order } from "../query/order.ts";
import type { QueryOptions } from "../query/option.ts";
import {
    type CompositeName,
    type RecordImage,
    TABLE,
    type Select,
    type SelectRecord,
    Table,
    type UniqueKey,
} from "../table/table.ts";
import type { Row } from "../table/row.ts";
import { Change } from "./change.ts";
import type { LogPosition } from "./position.ts";
import type { Overlay, Snapshot } from "./snapshot.ts";
import { RelationalQueryBuilder } from "./query.ts";
import { IdentityMap } from "./identity.ts";
import { SpanPath } from "@destack/environment";

/** The runs of a transaction losing races, the first and four reruns, each rerun at once. */
const TRANSACTION_ATTEMPTS = 5;

/** A race a transaction loses: the engine's serialization failure, or a stale read at commit. */
export type LostRace = "TRANSACTION_CONFLICT" | "UPDATE_CONFLICT";

/** The transaction each lost race reruns: an optimistic one over the log, or the database's own. */
const RACE_KINDS = { UPDATE_CONFLICT: "log", TRANSACTION_CONFLICT: "database" } as const;

/** One row a change set writes: its image before the first and after the last write, or null. */
export interface RowChange {
    /** The written table. */
    readonly table: Table;
    /** The image before the first write, null for one the set creates. */
    readonly before: Row | null;
    /** The image after the last write, null for one the set removes. */
    readonly after: Row | null;
}

/** One recorded scan: its compiled predicate, and whether it read whole rows or logged images. */
interface ScanRead {
    /** The compiled predicate the scanned rows met. */
    readonly match: ReturnType<typeof Predicate.compile>;
    /** What the scan read of each row. */
    readonly kind: ReadKind;
}

/** What a transaction read, by table, which its commit checks the log against. */
export class ReadSet {
    /** The tables read, by SQL name. */
    readonly #tables = new Map<string, Table>();
    /** The names of the keys read, by table, and whether any read took the whole row. */
    readonly #keys = new Map<string, Map<string, ReadKind>>();
    /** The conditions scans met, by table and scan key, with what each read. */
    readonly #matches = new Map<string, Map<string, ScanRead>>();

    /** Record a read of one whole row by its key. */
    row(table: Table, key: Row): void {
        this.#key(table, key, "row");
    }

    /** Record a read of one row's logged image by its key. */
    image(table: Table, key: Row): void {
        this.#key(table, key, "image");
    }

    /** Record a scan of the whole rows meeting a condition. */
    rows(table: Table, where: Condition): void {
        this.match(table, Condition.resolve(where, Namespace.fields(table)), "row");
    }

    /** Record a scan of the logged images of the rows meeting a condition. */
    images(table: Table, where: Condition): void {
        this.match(table, Condition.resolve(where, Namespace.fields(table)), "image");
    }

    /** Record a read of the logged images of the rows whose column has one of some values. */
    imagesOf(table: Table, column: string, values: readonly string[]): void {
        const conditions = values.map((value) => Condition.equal({ [column]: value }));
        this.match(table, Condition.any(conditions, table), "image");
    }

    /** Record an existence check, touched only when a row enters or leaves the condition. */
    exists(table: Table, where: Condition): void {
        const predicate = Condition.resolve(where, Namespace.fields(table));
        const isLogged = [...Predicate.fields(predicate)].every(
            (field) => (JsonKey.split(field)?.column ?? field) in table[TABLE].logged,
        );
        this.match(table, predicate, isLogged ? "exists" : "row");
    }

    /** Record a read of one row by its key, a whole row read outranking an image read. */
    #key(table: Table, key: Row, kind: ReadKind): void {
        // record the strongest read of the key
        const name = this.#table(table);
        const keys = this.#keys.get(name) ?? new Map<string, ReadKind>();
        const keyName = Key.name(table, key);
        keys.set(keyName, keys.get(keyName) === "row" ? "row" : kind);
        this.#keys.set(name, keys);
    }

    /** Record a scan of the rows a predicate matches, whole or as logged images. */
    match(table: Table, predicate: Predicate, kind: ReadKind): void {
        // add the compiled predicate to the table's scans once per predicate and kind
        const name = this.#table(table);
        const matches = this.#matches.get(name) ?? new Map<string, ScanRead>();
        const key = `${kind} ${ReadSet.#scanKey(predicate)}`;
        if (!matches.has(key)) {
            matches.set(key, { match: Predicate.compile(predicate, table), kind });
        }
        this.#matches.set(name, matches);
    }

    /** Key a predicate by its shape and its literals. */
    static #scanKey(predicate: Predicate): string {
        const literals: Comparable[] = [];
        const shape = Predicate.key(predicate, literals);

        return `${shape} ${canonicalize(literals)}`;
    }

    /** Record every read another set recorded, with the stronger read of a key. */
    add(other: ReadSet): void {
        // take the other set's tables, keys and scans
        for (const [name, table] of other.#tables) {
            this.#tables.set(name, table);
        }
        for (const [name, keys] of other.#keys) {
            const recorded = this.#keys.get(name) ?? new Map<string, ReadKind>();
            for (const [key, kind] of keys) {
                recorded.set(key, recorded.get(key) === "row" ? "row" : kind);
            }
            this.#keys.set(name, recorded);
        }
        for (const [name, matches] of other.#matches) {
            this.#matches.set(name, new Map([...(this.#matches.get(name) ?? []), ...matches]));
        }
    }

    /** The tables the transaction read. */
    get tables(): readonly Table[] {
        return [...this.#tables.values()];
    }

    /** Report whether a committed or written change touches a read row, or a row a scan selects. */
    touches(change: Change | RowChange): boolean {
        // pass a change of a table the set never read
        const { table } = change;
        const name = table[TABLE].sqlName;
        const keys = this.#keys.get(name);
        const matches = this.#matches.get(name);
        if (keys === undefined && matches === undefined) {
            return false;
        }

        // take the images under and after the change, and the changed row's key
        const isLogged = "operation" in change;
        const before = isLogged ? Change.before(change) : change.before;
        const after = isLogged ? Change.after(change) : change.after;
        const keyName = Key.name(table, present(after ?? before, `the row ${name} changes`));

        // let an update of only unlogged columns pass reads of logged images, comparing them once when asked
        let isUnseen: boolean | undefined;
        const isSeen = (kind: ReadKind) => {
            // see every change of a row read whole
            if (kind === "row") {
                return true;
            }

            // see an image read unless only unlogged columns changed
            isUnseen ??=
                before !== null &&
                after !== null &&
                JsonValue.equals(table[TABLE].encode(before), table[TABLE].encode(after));

            return !isUnseen;
        };

        // compare the change's key and both of its images
        const read = keys?.get(keyName);
        const isKeyRead = read !== undefined && isSeen(read);
        const isScanned = [...(matches?.values() ?? [])].some(({ match, kind }) => {
            // an existence check changes only when a row enters or leaves the predicate
            if (kind === "exists") {
                const was = before !== null && Predicate.matches(match, before);
                const is = after !== null && Predicate.matches(match, after);

                return was !== is;
            }

            return (
                isSeen(kind) &&
                [before, after].some((image) => image !== null && Predicate.matches(match, image))
            );
        });

        return isKeyRead || isScanned;
    }

    /** Record a table by its SQL name and return the name. */
    #table(table: Table): string {
        const name = table[TABLE].sqlName;
        this.#tables.set(name, table);

        return name;
    }
}

/** What a transaction writes by table and key: each row before its first and after its last. */
export class ChangeSet {
    /** The written rows, by table and key name. */
    readonly #rows = new Map<string, RowChange>();
    /** The written rows grouped by table SQL name, for O(table) overlay and change reads. */
    readonly #byTable = new Map<string, Map<string, RowChange>>();
    /** The writes so far, by table SQL name. */
    readonly #writes = new Map<string, number>();
    /** The append-only undo log supporting O(1) savepoint marks and O(k) rollbacks. */
    readonly #undo: {
        readonly key: string;
        readonly sqlName: string;
        readonly previous: RowChange | undefined;
    }[] = [];
    /** The rows whose images differ, kept until the next write. */
    #changes: readonly RowChange[] | undefined;

    /** Record a write of one row: before, null for a creation, and after, null for a removal. */
    write({ table, before, after }: RowChange): void {
        // key the row by its present image, refusing a table without a key
        if (table[TABLE].key.length === 0) {
            throw new TypeError(`'${table[TABLE].name}' has no key to write rows by`);
        }
        const image = after ?? before;
        if (image === null) {
            throw new TypeError(`a write to '${table[TABLE].name}' has no row before or after`);
        }
        const name = Key.name(table, image);

        // record the row's first image before and its latest after, counting the write
        const first = this.#rows.get(name);
        const entry: RowChange = {
            table,
            before: first === undefined ? before : first.before,
            after,
        };
        this.#rows.set(name, entry);
        const sqlName = table[TABLE].sqlName;
        let group = this.#byTable.get(sqlName);
        if (group === undefined) {
            group = new Map();
            this.#byTable.set(sqlName, group);
        }
        group.set(name, entry);
        this.#undo.push({ key: name, sqlName, previous: first });
        this.#writes.set(sqlName, (this.#writes.get(sqlName) ?? 0) + 1);
        this.#changes = undefined;
    }

    /** Count the writes of some tables or every table so far, rewrites included. */
    writes(tables: readonly Table[] | "every"): number {
        // count every table's writes
        if (tables === "every") {
            return [...this.#writes.values()].reduce((count, writes) => count + writes, 0);
        }

        // count the tables' writes
        return tables.reduce(
            (count, table) => count + (this.#writes.get(table[TABLE].sqlName) ?? 0),
            0,
        );
    }

    /** The rows that differ from their images before the set, in write order. */
    get changes(): readonly RowChange[] {
        this.#changes ??= [...this.#rows.values()].filter(isChanged);

        return this.#changes;
    }

    /** Read the written rows as an overlay of the database's, by table and key, at each read. */
    overlay(): Overlay {
        return {
            rows: async (table) => {
                // skip scanning when this transaction has no buffered rows for the table
                const group = this.#byTable.get(table[TABLE].sqlName);
                const keyed = new Map<string, Row | null>();
                if (group === undefined || group.size === 0) {
                    return keyed;
                }

                // index the table's latest images by their existing key name
                for (const [key, change] of group) {
                    const after = change.after === null ? null : table[TABLE].image(change.after);
                    keyed.set(key, after);
                }

                return keyed;
            },
            changes: async (table) => this.#changed(table),
        };
    }

    /** List a table's changed rows as images, before the set's first write and after its last. */
    #changed(table: Table): RowChange[] {
        // skip scanning when this transaction has no buffered rows for the table
        const group = this.#byTable.get(table[TABLE].sqlName);
        if (group === undefined || group.size === 0) {
            return [];
        }

        // take the table's rows that differ from their first image, each image as the table reads it
        const image = (row: Row | null) => (row === null ? null : table[TABLE].image(row));

        return [...group.values()]
            .filter(isChanged)
            .map((change) => ({ table, before: image(change.before), after: image(change.after) }));
    }

    /** Mark the current write position in O(1) for a later rollback or diff. */
    mark(): number {
        return this.#undo.length;
    }

    /** Roll back every write recorded since an earlier mark in O(k) time. */
    rollback(mark: number): void {
        // leave an unchanged set as it is
        if (this.#undo.length <= mark) {
            return;
        }

        // undo each write in reverse order
        while (this.#undo.length > mark) {
            const entry = this.#undo.pop();
            if (entry === undefined) {
                break;
            }
            const group = this.#byTable.get(entry.sqlName);
            if (entry.previous === undefined) {
                this.#rows.delete(entry.key);
                group?.delete(entry.key);
            } else {
                this.#rows.set(entry.key, entry.previous);
                group?.set(entry.key, entry.previous);
            }
        }
        this.#changes = undefined;
    }

    /** List rows written since a mark: write order for one table, row-set order for all. */
    sinceMark(mark: number, table?: Table): RowChange[] {
        // collect keys written since the mark
        const sqlName = table?.[TABLE].sqlName;
        const touched = new Set<string>();
        for (let index = mark; index < this.#undo.length; index += 1) {
            const entry = this.#undo[index];
            if (entry !== undefined && (sqlName === undefined || entry.sqlName === sqlName)) {
                touched.add(entry.key);
            }
        }
        if (touched.size === 0) {
            return [];
        }

        // collect changed rows
        const changed: RowChange[] = [];

        // read one table's rows in write order
        if (sqlName !== undefined) {
            const group = this.#byTable.get(sqlName);
            for (const key of touched) {
                const change = group?.get(key);
                if (change !== undefined && isChanged(change)) {
                    changed.push(change);
                }
            }
        }
        // read all tables in row-set order
        else {
            for (const [key, change] of this.#rows) {
                if (touched.has(key) && isChanged(change)) {
                    changed.push(change);
                }
            }
        }

        return changed;
    }

    /** Copy the set as it stands, to inspect an earlier snapshot. */
    copy(): ChangeSet {
        const copied = new ChangeSet();
        for (const [name, change] of this.#rows) {
            copied.#rows.set(name, change);
        }

        return copied;
    }

    /** Read the set's row change for a key, absent if unwritten. */
    change(table: Table, key: Row): RowChange | undefined {
        return this.#rows.get(Key.name(table, key));
    }

    /** Read the set's row for a key: its latest image, null once removed, absent if unwritten. */
    written(table: Table, key: Row): Row | null | undefined {
        return this.#rows.get(Key.name(table, key))?.after;
    }

    /** Read the set's rows of a table by key name: each latest image, null once removed. */
    writtenRows(table: Table): Map<string, Row | null> {
        // take the latest image of each row of the table
        const group = this.#byTable.get(table[TABLE].sqlName);
        const rows = new Map<string, Row | null>();
        if (group !== undefined) {
            for (const [key, change] of group) {
                rows.set(key, change.after);
            }
        }

        return rows;
    }

    /** Apply the changes, then the records once the reads still stand, in one transaction. */
    async commit(
        database: DatabaseConnection,
        base: LogPosition,
        reads: ReadSet,
        records: (transaction: DatabaseConnection) => Promise<void>,
    ): Promise<void> {
        // coalesce concurrent PostgreSQL commits into a shared group-commit transaction
        if (database.dialect === "postgresql") {
            return await database.state.commitGroup.enqueue({
                database,
                changes: this,
                base,
                reads,
                records,
            });
        }

        return await this.commitAlone(database, base, reads, records);
    }

    /** Apply this change set alone in its own database transaction. */
    async commitAlone(
        database: DatabaseConnection,
        base: LogPosition,
        reads: ReadSet,
        records: (transaction: DatabaseConnection) => Promise<void>,
    ): Promise<void> {
        // validate reads under the lock before the records, and check references after the writes
        let position: LogPosition | undefined;
        try {
            await database.transaction(
                async (transaction) => {
                    // lock and read the log head when validating reads, pipelined with the writes
                    const reading = reads.tables.length === 0 ? undefined : transaction.log.lock();
                    const writing = this.apply(transaction);
                    const settled = await Promise.allSettled([reading, writing]);
                    const [read, written] = settled;
                    position = read.status === "fulfilled" ? read.value : undefined;

                    // refuse once a commit since the base touched a read
                    if (written.status === "fulfilled" && position !== undefined) {
                        await ChangeSet.requireCurrent(transaction, base, reads, position);
                    }

                    // fail with the first failure
                    const failed = settled.find((each) => each.status === "rejected");
                    if (failed !== undefined) {
                        throw failed.reason;
                    }

                    // write the records, such as migrations, only once the reads stand
                    await records(transaction);
                },
                {
                    ...(this.isDeferred(database.dialect)
                        ? { constraints: "deferred" as const }
                        : {}),
                    isolationLevel: "read committed",
                },
            );
        } catch (error) {
            // refuse a failed write as a lost race once a commit since the base touched a read
            if (position !== undefined && !DatabaseError.is(error, "UPDATE_CONFLICT")) {
                await ChangeSet.requireCurrent(database, base, reads, position);
            }
            throw error;
        }
    }

    /** Write the set's changes in sequential phases, pipelining runs within each phase. */
    async apply(transaction: DatabaseConnection): Promise<void> {
        const changes = await this.#writePlaceholders(transaction);
        for (const phase of ChangeSet.#phases(changes, transaction.dialect)) {
            await Promise.all(phase.map((run) => ChangeSet.#apply(transaction, run)));
        }
    }

    /** Write placeholders into the unique keys of rows that earlier changes use. */
    async #writePlaceholders(transaction: DatabaseConnection): Promise<readonly RowChange[]> {
        // visit each table with unique keys beside its primary one
        const { environment } = transaction.state;
        const placeholders = new Map<RowChange, Row>();
        for (const [table, changes] of Map.groupBy(this.changes, (change) => change.table)) {
            // skip changes that free no key, or use none
            const isFreeing = (change: RowChange) => {
                const operation = ChangeSet.#operation(change, transaction.dialect);

                return operation === "single" || operation === "delete";
            };
            const isKeyed = changes.length > 1 && table[TABLE].uniqueKeys.length > 1;
            if (
                !isKeyed ||
                changes.every(({ after }) => after === null) ||
                !changes.some(isFreeing)
            ) {
                continue;
            }

            // find the rows whose keys an earlier change uses
            const keysOf = uniqueKeysOf(table);
            const used = new Set<string>();
            for (const change of changes) {
                const before = keysOf(change.before);
                const after = keysOf(change.after);
                const blocked = [...before].filter(([name]) => used.has(name) && !after.has(name));
                for (const [, key] of blocked) {
                    // replace a column that the change writes, else any of the key
                    const changed = change.after === null ? [] : changedColumns(change);
                    const written = key.columns.filter((column) => changed.includes(column));
                    const columns = written.length === 0 ? key.columns : written;
                    const count = placeholders.size + 1;
                    const placeholder = Key.placeholder(table, columns, count, environment);
                    placeholders.set(change, { ...placeholders.get(change), ...placeholder });
                }
                for (const name of after.keys()) {
                    used.add(name);
                }
            }
        }

        // write the placeholders before the changes
        if (placeholders.size === 0) {
            return this.changes;
        }
        for (const [{ table, before }, placeholder] of placeholders) {
            await transaction
                .update(table)
                .set(placeholder)
                .where(Key.match(table, present(before, "the row before a change")));
        }

        // write the final values over them
        return this.changes.map((change) => {
            const placeholder = placeholders.get(change);

            return placeholder === undefined
                ? change
                : { ...change, before: { ...change.before, ...placeholder } };
        });
    }

    /** Report whether this change set defers constraints. */
    isDeferred(dialect: Dialect): boolean {
        // defer only when constraints can transiently fail between rows of the batch
        if (this.changes.length <= 1) {
            return false;
        }

        // defer deletes and key-moving updates, and collect tables receiving inserts
        const inserts = new Set<string>();
        for (const change of this.changes) {
            // defer deletes
            if (change.after === null) {
                return true;
            }
            // collect tables receiving inserts
            else if (change.before === null) {
                inserts.add(change.table[TABLE].sqlName);
            }
            // defer key-moving updates
            else if (ChangeSet.#operation(change, dialect) === "single") {
                return true;
            }
        }

        // skip deferring when no rows are inserted
        if (inserts.size === 0) {
            return false;
        }

        // defer when any written table has a foreign key targeting an inserted table
        for (const change of this.changes) {
            for (const constraint of change.table[TABLE].constraints(dialect)) {
                if (constraint.kind === "foreignKey" && inserts.has(constraint.references)) {
                    return true;
                }
            }
        }

        return false;
    }

    /** Group non-single changes into sequential phases of FK-safe per-table batches. */
    static #phases(changes: Iterable<RowChange>, dialect: Dialect): RowChange[][][] {
        // split around single-row updates and delete-then-insert barriers, coalescing each phase
        const phases: RowChange[][][] = [];
        const inserts = new Map<Table, RowChange[]>();
        const updates = new Map<Table, RowChange[]>();
        const deletes = new Map<Table, RowChange[]>();
        const flush = () => {
            // apply inserts (referenced tables first), then plain updates, then deletes (referencing tables first)
            const phase: RowChange[][] = [];
            for (const table of orderTables(inserts.keys(), "parentsFirst")) {
                const batch = inserts.get(table);
                if (batch !== undefined) {
                    phase.push(batch);
                }
            }
            for (const batch of updates.values()) {
                phase.push(batch);
            }
            for (const table of orderTables(deletes.keys(), "childrenFirst")) {
                const batch = deletes.get(table);
                if (batch !== undefined) {
                    phase.push(batch);
                }
            }
            if (phase.length > 0) {
                phases.push(phase);
            }
            inserts.clear();
            updates.clear();
            deletes.clear();
        };

        // group each non-single change by operation and table, flushing around single updates and delete-then-insert
        for (const change of changes) {
            const operation = ChangeSet.#operation(change, dialect);
            if (operation === "single") {
                flush();
                phases.push([[change]]);
                continue;
            }
            if (operation === "insert" && deletes.size > 0) {
                flush();
            }
            const target =
                operation === "insert" ? inserts : operation === "update" ? updates : deletes;
            const existing = target.get(change.table);
            if (existing === undefined) {
                target.set(change.table, [change]);
            } else {
                existing.push(change);
            }
        }
        flush();

        return phases;
    }

    /** Read how a change applies: inserted, updated or deleted in batches, else alone. */
    static #operation(
        change: RowChange,
        dialect: Dialect,
    ): "insert" | "update" | "delete" | "single" {
        // batch insertions and removals
        const { table, before, after } = change;
        if (before === null) {
            return "insert";
        } else if (after === null) {
            return "delete";
        }

        // batch an update keeping its primary key and every unique key (including partial unique indexes)
        const definition = table[TABLE];
        const changed = changedColumns(change);
        const isKeyMoved = definition.uniqueKeys.some((key) => {
            // treat entering, leaving or changing a covered unique key as moving it
            const covers = covering(table, key);
            const wasCovered = covers(before);
            const isCovered = covers(after);

            return wasCovered !== isCovered || (isCovered && !sameKey(table, key, before, after));
        });
        const isBytes = [...definition.key, ...changed].some(
            (column) => definition.column(column).definition.kind === "binary",
        );
        const isBlob = definition.entries.some(
            ([, column]) => column.definition.blob !== undefined,
        );
        const isPlain =
            Key.name(table, before) === Key.name(table, after) &&
            !isKeyMoved &&
            !(isBytes && dialect === "sqlite") &&
            !isBlob;

        return isPlain ? "update" : "single";
    }

    /** Apply one run of changes: batched inserts and deletes, updates by changed columns. */
    static async #apply(transaction: DatabaseConnection, run: readonly RowChange[]): Promise<void> {
        // read the run's table and operation from its first change
        const first = nth(run, 0);
        const { table } = first;
        const operation = ChangeSet.#operation(first, transaction.dialect);

        // insert created rows
        if (operation === "insert") {
            const rows = run.flatMap((change) => (change.after === null ? [] : [change.after]));
            await transaction.insert(table).values(rows);
        }
        // delete removed rows by key
        else if (operation === "delete") {
            await transaction.remove(
                table,
                run.flatMap((change) => (change.before === null ? [] : [change.before])),
            );
        }
        // update multiple plain rows together
        else if (operation === "update" && run.length > 1) {
            await ChangeSet.#update(transaction, run);
        }
        // update a single row or a row moving its key or unique values directly
        else {
            await ChangeSet.#set(transaction, first);
        }
    }

    /** Set one changed row's changed columns where its key was. */
    static async #set(transaction: DatabaseConnection, change: RowChange): Promise<void> {
        // write the changed columns where the row's key was
        const { table } = change;
        const { before, after } = ChangeSet.#images(change);
        const changed = changedColumns(change);
        await transaction
            .update(table)
            .set(Object.fromEntries(changed.map((column) => [column, after[column]])))
            .where(Key.match(table, before));
    }

    /** Read a changed row's images before and after, refusing a creation or a removal. */
    static #images(change: RowChange): { readonly before: Row; readonly after: Row } {
        const { table, before, after } = change;
        if (before === null || after === null) {
            throw new TypeError(
                `a change of a '${table[TABLE].name}' row has no row before or after`,
            );
        }

        return { before, after };
    }

    /** Update plain rows, one statement per set of changed columns. */
    static async #update(
        transaction: DatabaseConnection,
        run: readonly RowChange[],
    ): Promise<void> {
        // group the rows by the columns they change, sending every group at once
        const groups = Map.groupBy(run, (change) => changedColumns(change).join(","));
        await Promise.all(
            [...groups.values()].map((group) => ChangeSet.#updateGroup(transaction, group)),
        );
    }

    /** Update one group of rows changing the same columns together. */
    static async #updateGroup(
        transaction: DatabaseConnection,
        group: readonly RowChange[],
    ): Promise<void> {
        // update the group from one JSON array of each row's key and changed values
        const { table } = nth(group, 0);
        const key = table[TABLE].key;
        const changed = changedColumns(nth(group, 0));
        const tuples = group.map((change) => {
            const { before, after } = ChangeSet.#images(change);

            return [
                ...key.map((column) => jsonOf(table, column, before)),
                ...changed.map((column) => ChangeSet.#element(transaction, table, column, after)),
            ];
        });
        await tupleUpdate(table, key, changed, transaction.dialect).run(transaction, {
            tuples: JSON.stringify(tuples),
        });
    }

    /** Write a changed column's JSON array element, encrypting a sensitive value. */
    static #element(
        transaction: DatabaseConnection,
        table: Table,
        column: string,
        row: Row,
    ): unknown {
        // take a value without encryption
        const { definition } = table[TABLE].column(column);
        const value = row[column];
        if (definition.encryption === undefined || value === undefined || value === null) {
            return jsonOf(table, column, row);
        }

        // encrypt the driver value under the transaction's cipher
        const cipher = ColumnCipher.require(transaction.state.cipher, { definition });

        return cipher.encrypt(
            definition.encode(value, ENCRYPTED_DIALECT),
            definition.name,
            definition.encryption,
        );
    }

    /** Refuse with `CONCURRENT_UPDATE` once a commit up to a position touched the reads. */
    static async requireCurrent(
        transaction: DatabaseConnection,
        base: LogPosition,
        reads: ReadSet,
        position: LogPosition,
    ): Promise<void> {
        // pass a transaction that read nothing
        const tables = reads.tables;
        if (tables.length === 0) {
            return;
        }

        // refuse a log that restarted since the base
        if (position.epoch !== base.epoch) {
            throw DatabaseError.of(
                "UPDATE_CONFLICT",
                "cannot commit the transaction: database log restarted since the read",
            );
        }

        // read every change after the base, page by page, refusing once the log compacted some
        for (let after = base.sequence; after < position.sequence;) {
            const page = await transaction.log.read({ tables, after }).catch((error: unknown) => {
                if (DatabaseError.is(error, "CHANGES_NOT_FOUND")) {
                    throw DatabaseError.of(
                        "UPDATE_CONFLICT",
                        "cannot commit the transaction: read changes gone from the log",
                    );
                }
                throw error;
            });

            // refuse a change up to the position that touched a read, skipping SQLite's own writes past it
            const committed = page.changes.filter((change) => change.sequence <= position.sequence);
            const touched = committed.find((change) => reads.touches(change));
            if (touched !== undefined) {
                // record the change on the losing span: its table, row key, operation and changed columns
                const name = touched.table[TABLE].name;
                const images = {
                    table: touched.table,
                    before: Change.before(touched),
                    after: Change.after(touched),
                };
                transaction.state.scope.span.current()?.setAttributes({
                    "destack.conflict.table": name,
                    "destack.conflict.key": Object.values(touched.key).map(String),
                    "destack.conflict.operation": touched.operation,
                    "destack.conflict.columns": changedColumns(images),
                });
                throw DatabaseError.of(
                    "UPDATE_CONFLICT",
                    `cannot commit the transaction: another commit changed what it read in '${name}'`,
                );
            }

            // end at the last page
            if (page.sequence <= after) {
                return;
            }
            after = page.sequence;
        }
    }
}

/** A transaction in progress over a database: its start position, reads and writes. */
export class Transaction {
    /** The database the transaction reads and commits to. */
    readonly database: DatabaseConnection;
    /** The transaction's start position, checked against the log at commit, null if read-only. */
    readonly #base: LogPosition | null;
    /** What the transaction read. */
    readonly reads = new ReadSet();
    /** What the transaction writes. */
    readonly changes = new ChangeSet();
    /** The records the transaction writes once at commit, the last of a key alone. */
    readonly #records: {
        readonly write: (transaction: DatabaseConnection) => Promise<void>;
        readonly key?: string;
    }[] = [];
    /** The items the transaction writes in one batch per writer at commit, in order. */
    readonly #batched: { readonly writer: BatchWriter<unknown>; readonly item: unknown }[] = [];
    /** The participants enlisted in the commit, by key in the order they enlisted. */
    readonly #participants = new Map<string, Participant>();
    /** The identifiers the transaction derived so far, counted from zero in every attempt. */
    #derived = 0;
    /** The committed rows the transaction and its views read by key, each read once. */
    readonly #committed: IdentityMap;
    /** Whether the commit checks the reads, false once its writes stand apart from them. */
    #isReadChecked = true;

    /** Start a transaction at a position, or one that only reads at null. */
    constructor(database: DatabaseConnection, base: LogPosition | null) {
        this.database = database;
        this.#base = base;
        this.#committed = new IdentityMap(base);
    }

    /** Start a transaction at the latest committed position. */
    static async open(database: DatabaseConnection): Promise<Transaction> {
        return new Transaction(database, await database.log.position());
    }

    /** Run an attempt again at once while it loses a race, in the transaction's span. */
    static async retry<Value>(
        database: DatabaseConnection,
        race: LostRace,
        run: () => Promise<Value>,
        signal?: AbortSignal,
    ): Promise<Value> {
        // run the attempts in the transaction's span, its duration by kind, its attempts on the span
        const { name, scope, environment } = database.state;
        const attributes = { "db.namespace": name, "destack.transaction.kind": RACE_KINDS[race] };
        let attempts = 0;
        const conflicts: string[] = [];
        const attempted = () => ({
            ...attributes,
            "destack.transaction.attempts": attempts,
            ...(conflicts.length === 0 ? {} : { "destack.transaction.conflicts": conflicts }),
        });

        return scope.span(
            "destack.transaction.run",
            attributes,
            async (span) => {
                // count the transaction and each attempt in the totals of the spans its context runs in
                const entered = environment.telemetry.context.active();
                SpanPath.add(entered, { "destack.transaction.count": 1 });
                const attempt = () => {
                    attempts += 1;
                    SpanPath.add(entered, { "destack.transaction.attempts": 1 });

                    return run();
                };
                try {
                    return await Transaction.#retry(
                        database,
                        race,
                        attempt,
                        (error) => conflicts.push(Failure.of(error).message),
                        signal,
                    );
                } finally {
                    span.setAttributes(attempted());
                }
            },
            { duration: { attributes } },
        );
    }

    /** Run an attempt again at once while it loses a race, until the attempts run out. */
    static async #retry<Value>(
        database: DatabaseConnection,
        race: LostRace,
        run: () => Promise<Value>,
        lost: (error: unknown) => void,
        signal?: AbortSignal,
    ): Promise<Value> {
        for (let attempt = 1; ; attempt++) {
            try {
                return await run();
            } catch (error) {
                // rethrow any other failure, and a lost race once the attempts run out
                if (!DatabaseError.is(error, race) || attempt >= TRANSACTION_ATTEMPTS) {
                    throw error;
                }

                // record what the race was lost to, count it, and expire the cached reads so the rerun reads anew
                lost(error);
                database.state.retries.add(1, { "db.namespace": database.state.name });
                database.state.commits.expire();

                // stop once the caller aborts
                signal?.throwIfAborted();
            }
        }
    }

    /** Start a read-only transaction that derives identifiers from a position. */
    static reading(database: DatabaseConnection, position = 0): Transaction {
        const transaction = new Transaction(database, null);
        transaction.#derived = position;

        return transaction;
    }

    /** Whether the transaction only reads, such as a query's, which never commits. */
    get isReading(): boolean {
        return this.#base === null;
    }

    /** The log position the transaction started at, refusing a transaction that only reads. */
    get base(): LogPosition {
        if (this.#base === null) {
            throw new TypeError("a reading transaction has no start position");
        }

        return this.#base;
    }

    /** Refuse as a lost race once a commit after the transaction's start changed what it read. */
    async requireCurrent(): Promise<void> {
        // read the position and the changes since the base from the database, past the cache
        const base = this.#base;
        if (base !== null && this.reads.tables.length > 0) {
            await this.database.transaction(async (transaction) => {
                const position = await transaction.log.position();
                await ChangeSet.requireCurrent(transaction, base, this.reads, position);
            });
        }
    }

    /** Show the database as the transaction sees it, its writes over live rows, recording reads. */
    view(): Snapshot {
        // read each committed row once in a transaction that commits, whose commit checks it
        const committed = this.isReading ? undefined : this.#committed;

        return this.database
            .snapshot()
            .recording(this.reads)
            .layer(this.changes.overlay(), committed);
    }

    /** Read one whole row by its key with the transaction's writes, recording the read. */
    async row<Definition extends Table>(
        table: Definition,
        key: Key,
    ): Promise<Select<Definition> | null> {
        this.reads.row(table, key);

        return this.#row(table, key);
    }

    /** Read a table's whole rows with the transaction's writes, recording each read. */
    read<Definition extends Table>(
        table: Definition,
    ): RelationalQueryBuilder<Definition, SelectRecord<Definition>> {
        // write each query on records as one on rows
        const definition = table[TABLE];

        return new RelationalQueryBuilder(
            table,
            async (options) => {
                // record the read of the rows
                const query = definition.query(options);
                const { where = {} } = query;
                this.reads.rows(table, where);

                return this.#rows(table, Condition.resolve(where, Namespace.fields(table)), query);
            },
            async (key) => {
                this.reads.row(table, key);

                return this.#row(table, key);
            },
            async (condition) => {
                // record the existence check, using a point read for a single key
                const where = definition.condition(condition);
                this.reads.exists(table, where);
                const split = Key.split(table, where);
                if (split !== undefined) {
                    const row = await this.#row(table, split.key);

                    return (
                        row !== null &&
                        split.rest.every(([property, expected]) => row[property] === expected)
                    );
                }
                const predicate = Condition.resolve(where, Namespace.fields(table));

                return (await this.#rows(table, predicate, { where, limit: 1 })).length > 0;
            },
        );
    }

    /** Prepare a read of a table's committed rows matching a condition, in order up to a limit. */
    #prepare(
        table: Table,
        where: SQL,
        slots: readonly (Column | JsonKey | undefined)[],
        order: Order | undefined,
        limit: number | undefined,
    ): PreparedQuery {
        // select every column of the matching rows in order up to the limit, rendered once
        const query = this.database.select().from(table).where(where);
        const ordered = order === undefined ? query : query.orderBy(...Order.render(order, table));
        const ranges = order === undefined ? [] : Order.ranges(order, table);
        const rows = limit === undefined ? ordered : ordered.within(ranges).limit(limit);

        return PreparedQuery.of(rows, table[TABLE].columns, slots, this.database);
    }

    /** Read one row by its key with the transaction's writes, unrecorded. */
    async #row<Definition extends Table>(
        table: Definition,
        key: Key,
    ): Promise<Select<Definition> | null> {
        // take the transaction's write of the row or the committed row
        const written = this.changes.written(table, key);
        if (written !== undefined) {
            return written === null ? null : Table.completeRow(table, written);
        }

        // read the committed row once when the commit checks it, and afresh in a reading transaction
        const committed = this.isReading ? new IdentityMap(null) : this.#committed;
        const [row = null] = await committed.read(this.database, table, [key]);

        return row === null ? null : Table.completeRow(table, row);
    }

    /** Read the rows meeting a condition with the transaction's writes, unrecorded. */
    async #rows<Definition extends Table>(
        table: Definition,
        where: Predicate,
        options: QueryOptions,
    ): Promise<Select<Definition>[]> {
        // read enough committed rows in order to fill the limit after the writes replace some
        const order = Order.complete(Order.of(options.orderBy ?? {}), table);
        const written = this.changes.writtenRows(table);
        const limit = options.limit === undefined ? undefined : options.limit + written.size;
        const ordering = order.map((key) => `${key.column} ${key.direction}`).join(",");
        const { prepared, literals } = this.database.state.preparedQueries.matching(
            table,
            where,
            `committed order ${ordering} limit ${String(limit ?? "none")}`,
            (rendered, slots) => this.#prepare(table, rendered, slots, order, limit),
        );
        const committed = await prepared.rows<Select<Definition>>(this.database, literals);

        // replace the rows the transaction wrote by its writes meeting the condition
        const predicate = Predicate.compile(where, table);
        const kept: Row[] = committed.filter((row) => !written.has(Key.name(table, row)));
        for (const row of written.values()) {
            if (row !== null && Predicate.matches(predicate, row)) {
                kept.push(row);
            }
        }

        // order and bound the rows
        const sorted = kept.toSorted((left, right) => Order.compare(order, table, left, right));
        const bounded = options.limit === undefined ? sorted : sorted.slice(0, options.limit);

        return bounded.map((row) => Table.completeRow(table, row));
    }

    /** Count the rows meeting a condition with the transaction's writes. */
    async count<Definition extends Table>(
        table: Definition,
        where?: QueryOptions<NoInfer<RecordImage<Definition>>, CompositeName<Definition>>["where"],
    ): Promise<number> {
        const found = await this.view()
            .read(table)
            .findMany(where === undefined ? {} : { where });

        return found.length;
    }

    /** Write records as their rows, refusing all of them when one duplicates a unique key. */
    async write(...given: readonly RowChange[]): Promise<void> {
        // store each record as its row, then refuse a predefined row, identical in every database
        const changes = given.map(({ table, before, after }) => ({
            table,
            before: before === null ? null : table[TABLE].row(before),
            after: after === null ? null : table[TABLE].row(after),
        }));
        for (const { table, before, after } of changes) {
            const image = after ?? before;
            if (image !== null && Key.isPredefined(table, image)) {
                throw DatabaseError.of(
                    "RECORD_INVALID",
                    `predefined row '${Key.name(table, image)}' of '${table[TABLE].name}' is invalid: cannot be written`,
                );
            }
        }

        // refuse a duplicate of a unique key, reading each table once and all tables together
        const tables = new Map<Table, RowChange[]>();
        // group each non-single change by operation and table, flushing around single updates
        for (const change of changes) {
            const written = tables.get(change.table);
            if (written === undefined) {
                tables.set(change.table, [change]);
            } else {
                written.push(change);
            }
        }
        await Promise.all(
            [...tables].map(([table, written]) => this.#requireUnique(table, written)),
        );

        // record each change
        for (const change of changes) {
            this.changes.write(change);
        }
    }

    /** List a table's changes whose unique keys other rows have. */
    async conflicts<Written extends RowChange>(
        table: Table,
        changes: readonly Written[],
    ): Promise<readonly Written[]> {
        // list the keys each change frees and gains
        const definition = table[TABLE];
        const keysOf = uniqueKeysOf(table);
        const namesOf = (row: Row | null) => keysOf(row === null ? null : definition.row(row));
        const moves = changes.map((change) => {
            const before = namesOf(change.before);
            const after = namesOf(change.after);

            return {
                change,
                freed: [...before.keys()].filter((name) => !after.has(name)),
                gained: [...after].filter(([name]) => !before.has(name)),
                row: change.after === null ? {} : definition.row(change.after),
            };
        });

        // read the rows with the gained keys, once for each set of columns with values
        const view = this.view();
        const sought = moves.flatMap(({ gained, row }) =>
            gained.map(([, key]) => ({
                row,
                columns: key.columns.filter((column) => row[column] !== null),
            })),
        );
        const read = await Promise.all(
            [...Map.groupBy(sought, ({ columns }) => columns.join()).values()].map((each) => {
                const { columns } = nth(each, 0);
                const tuples = each.map(({ row }) =>
                    columns.map((column) => jsonOf(table, column, row)),
                );

                return view.select(table, columns, tuples);
            }),
        );
        const used = new Set(read.flat().flatMap((row) => [...keysOf(row).keys()]));

        // leave out changes until no other row has a key of the rest
        let written = moves;
        for (let count = -1; count !== written.length;) {
            count = written.length;
            const freed = new Set(written.flatMap((move) => move.freed));
            const blocked = new Set([...used].filter((name) => !freed.has(name)));
            written = written.filter((move) => {
                const isFree = move.gained.every(([name]) => !blocked.has(name));
                for (const [name] of isFree ? move.gained : []) {
                    blocked.add(name);
                }

                return isFree;
            });
        }

        // list those left out
        const writable = new Set(written);

        return moves.filter((move) => !writable.has(move)).map(({ change }) => change);
    }

    /** Refuse rows sharing a unique key with another, in one recorded read. */
    async #requireUnique(table: Table, changes: readonly RowChange[]): Promise<void> {
        // refuse primary keys shared within this transaction, leaving committed ones to the database
        const definition = table[TABLE];
        const replaced = new Set(
            changes.flatMap(({ before }) => (before === null ? [] : [Key.name(table, before)])),
        );
        const inserted = new Set<string>();
        for (const { before, after } of changes) {
            if (after === null) {
                continue;
            }
            const name = Key.name(table, after);
            const isMoved = before === null || Key.name(table, before) !== name;
            if (!isMoved) {
                continue;
            }
            const existing = !replaced.has(name) ? this.changes.written(table, after) : undefined;
            if (inserted.has(name) || (existing !== undefined && existing !== null)) {
                throw DatabaseError.of(
                    "ROW_EXISTS",
                    "a record with the same unique key already exists",
                    { data: { table: definition.name, columns: [...definition.key] } },
                );
            }
            inserted.add(name);
        }

        // take the secondary unique keys each change sets, leaving out keys with nulls and unchanged ones
        const keyed = changes.flatMap(({ before, after }) =>
            after === null
                ? []
                : definition.uniqueKeys.slice(1).flatMap((key) => {
                      // decide whether the change sets the key and whether it leaves it unchanged
                      const covers = covering(table, key);
                      const isSet =
                          (key.isNullsNotDistinct ||
                              key.columns.every((column) => after[column] !== null)) &&
                          covers(after);
                      const isRetained =
                          before !== null && covers(before) && sameKey(table, key, before, after);

                      return isSet && !isRetained ? [{ key, covers, after }] : [];
                  }),
        );

        // skip changes setting no secondary unique key
        if (keyed.length === 0) {
            return;
        }

        // read the rows sharing the scalar values of any of the keys in one recorded read
        const shared = Condition.any(
            keyed.map(({ key, after }) => ({
                AND: [
                    Condition.equal(
                        Object.fromEntries(
                            key.columns.flatMap((column) => {
                                const value = Scalar.safeParse(after[column]);

                                return value.success ? [[column, value.data]] : [];
                            }),
                        ),
                    ),
                    key.where ?? {},
                ],
            })),
            table,
        );
        this.reads.match(table, shared, "row");
        const read: Row[] = await this.#rows(table, shared, {});

        // see the rows as the changes leave them: the ones they replace gone, their new ones added
        const rows = [
            ...read.filter((row) => !replaced.has(Key.name(table, row))),
            ...changes.flatMap(({ after }) => (after === null ? [] : [after])),
        ];

        // index the rows each key covers by their key value once per key
        const indexed = new Map<UniqueKey, Map<string, Row[]>>();
        const holders = (key: UniqueKey, covers: (row: Row) => boolean) => {
            // reuse a key's index, else build it
            const known = indexed.get(key);
            if (known !== undefined) {
                return known;
            }
            const held = Map.groupBy(rows.filter(covers), (row) => keyOf(table, key, row));
            indexed.set(key, held);

            return held;
        };

        // refuse the first key another row shares
        for (const { key, covers, after } of keyed) {
            const sharing = holders(key, covers).get(keyOf(table, key, after)) ?? [];
            const isShared = sharing.some((row) => row !== after);
            if (isShared) {
                // refuse a key a later commit took as a lost race
                await this.requireCurrent();
                throw DatabaseError.of(
                    "ROW_EXISTS",
                    "a record with the same unique key already exists",
                    {
                        data: { table: definition.name, columns: [...key.columns] },
                    },
                );
            }
        }
    }

    /** Run a step whose writes and records drop on failure, as a savepoint does, and rethrow. */
    async savepoint<Value>(run: () => Promise<Value>): Promise<Value> {
        const restore = this.#mark();
        try {
            return await run();
        } catch (error) {
            restore();
            throw error;
        }
    }

    /** Run a rehearsal over the transaction's rows, returning its value and changed rows. */
    async rehearse<Value>(
        run: () => Promise<Value>,
    ): Promise<{ readonly value: Value; readonly changes: readonly RowChange[] }> {
        const mark = this.changes.mark();
        const restore = this.#mark();
        try {
            const value = await run();

            return { value, changes: this.changes.sinceMark(mark) };
        } finally {
            restore();
        }
    }

    /** Mark the writes and records so far, answering how to drop every one made since. */
    #mark(): () => void {
        // note the write position, records and batched items so far
        const mark = this.changes.mark();
        const records = this.#records.length;
        const batched = this.#batched.length;

        // drop every one made since
        return () => {
            this.changes.rollback(mark);
            this.#records.splice(records);
            this.#batched.splice(batched);
        };
    }

    /** The position of the transaction's next derived identifier. */
    get position(): number {
        return this.#derived;
    }

    /** Take the position of the transaction's next derived identifier, alike in every attempt. */
    takePosition(): number {
        const position = this.#derived;
        this.#derived += 1;

        return position;
    }

    /** Write a record once at commit, before the changes, the last one of a key alone. */
    record(write: (transaction: DatabaseConnection) => Promise<void>, key?: string): void {
        this.#records.push(key === undefined ? { write } : { write, key });
    }

    /** Commit without checking the reads, for writes that stand whatever changed since the base. */
    ignoreReads(): void {
        this.#isReadChecked = false;
    }

    /** Enlist a participant in the commit, the first one of a key alone. */
    enlist(key: string, participant: Participant): void {
        if (!this.#participants.has(key)) {
            this.#participants.set(key, participant);
        }
    }

    /** Write an item at commit in one batch with the other items of its writer. */
    batch<Item>(writer: BatchWriter<Item>, item: Item): void {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each writer receives only the items batched with it
        this.#batched.push({ writer: writer as BatchWriter<unknown>, item });
    }

    /** Prepare the participants, commit, then confirm them, or cancel them on failure. */
    async commit(): Promise<void> {
        const prepared: Participant[] = [];
        try {
            // prepare each participant once, those a preparation enlists too, as one may write rows and records
            for (
                let key = this.#unprepared(prepared);
                key !== undefined;
                key = this.#unprepared(prepared)
            ) {
                const participant = present(this.#participants.get(key), `the participant ${key}`);
                await participant.prepare();
                prepared.push(participant);
            }

            await this.#commit();
        } catch (error) {
            // cancel the prepared participants, keeping the commit's failure first
            const cancelling = await Promise.allSettled(prepared.map((each) => each.cancel()));
            const failed = cancelling.flatMap((each): unknown[] =>
                each.status === "rejected" ? [each.reason] : [],
            );
            if (failed.length > 0) {
                throw new AggregateError(
                    [error, ...failed],
                    "transaction and the cancellation of its participants failed",
                    { cause: error },
                );
            }

            throw error;
        }

        // confirm each participant once the commit stands
        for (const participant of prepared) {
            await participant.confirm();
        }
    }

    /** Find the next enlisted participant that is not prepared. */
    #unprepared(prepared: readonly Participant[]): string | undefined {
        return [...this.#participants].find(([, each]) => !prepared.includes(each))?.[0];
    }

    /** Commit the records, batches and changes, refusing a read that changed since the base. */
    async #commit(): Promise<void> {
        // commit nothing for a transaction that wrote nothing
        if (
            this.changes.writes("every") === 0 &&
            this.#records.length === 0 &&
            this.#batched.length === 0
        ) {
            return;
        }

        // group the batched items by writer, in order
        const batches = new Map<BatchWriter<unknown>, unknown[]>();
        for (const { writer, item } of this.#batched) {
            const items = batches.get(writer) ?? [];
            items.push(item);
            batches.set(writer, items);
        }

        // keep the last record of each key
        const records = this.#records.filter(
            (record, index) =>
                record.key === undefined ||
                this.#records.findLastIndex((each) => each.key === record.key) === index,
        );

        // write every record and batch with the changes
        const reads = this.#isReadChecked ? this.reads : new ReadSet();
        await this.changes.commit(this.database, this.base, reads, async (transaction) => {
            await Promise.all([
                ...records.map((record) => record.write(transaction)),
                ...[...batches].map(([writer, items]) => writer(items, transaction)),
            ]);
        });
    }
}

/** Work beside a transaction's commit, tried before it and confirmed or cancelled after it. */
export interface Participant {
    /** Do the work the commit depends on, refusing the commit by throwing. */
    readonly prepare: () => Promise<void>;
    /** Finish the prepared work, once the commit stands. */
    readonly confirm: () => Promise<void>;
    /** Undo the prepared work, once the commit failed. */
    readonly cancel: () => Promise<void>;
}

/** Write a transaction's batched items at its commit. */
export type BatchWriter<Item> = (
    items: readonly Item[],
    transaction: DatabaseConnection,
) => Promise<void>;

/** What a read took: a whole row, the logged image, or whether any row matches a predicate. */
type ReadKind = "row" | "image" | "exists";

/** Read the unique keys a table's rows have, by names that rows with the same key share. */
function uniqueKeysOf(table: Table): (row: Row | null) => ReadonlyMap<string, UniqueKey> {
    const all = table[TABLE].uniqueKeys.map((key) => ({ key, covers: covering(table, key) }));

    return (row) => {
        // read none without a row
        if (row === null) {
            return new Map();
        }

        // skip a key with an empty column, whose empty values repeat
        const keys = all.filter(({ key, covers }) => {
            const isSet =
                key.isNullsNotDistinct || key.columns.every((column) => row[column] !== null);

            return isSet && covers(row);
        });

        return new Map(
            keys.map(({ key }) => [`${key.columns.join()}:${keyOf(table, key, row)}`, key]),
        );
    };
}

/** Decide whether a unique key covers a row: every row without a condition, else matches. */
function covering(table: Table, key: UniqueKey): (row: Row) => boolean {
    if (key.where === undefined) {
        return () => true;
    }
    const predicate = Predicate.compile(
        Condition.resolve(key.where, Namespace.fields(table)),
        table,
    );

    return (row) => Predicate.matches(predicate, row);
}

/** Order tables by foreign-key dependencies while keeping insertion order for independent ones. */
function orderTables(
    tables: Iterable<Table>,
    direction: "parentsFirst" | "childrenFirst",
): Table[] {
    // skip topological sorting for zero or one table
    const list = [...tables];
    if (list.length <= 1) {
        return list;
    }

    // map SQL table names to tables present in this batch
    const byName = new Map(list.map((table) => [table[TABLE].sqlName, table]));
    const visited = new Set<Table>();
    const ordered: Table[] = [];
    const visit = (table: Table) => {
        if (visited.has(table)) {
            return;
        }
        visited.add(table);
        for (const [, column] of table[TABLE].entries) {
            const targetName = column.definition.reference?.column().table;
            const target = targetName === undefined ? undefined : byName.get(targetName);
            if (target !== undefined && target !== table) {
                visit(target);
            }
        }
        ordered.push(table);
    };
    for (const table of list) {
        visit(table);
    }

    return direction === "parentsFirst" ? ordered : ordered.toReversed();
}

/** Decide whether a row change differs from the row before: a creation, removal or change. */
function isChanged(change: RowChange): boolean {
    // a creation or removal always differs from its other image
    if (change.before === null || change.after === null) {
        return change.before !== change.after;
    }

    // stop at the first column whose encoded canonical value differs
    for (const [property, column] of change.table[TABLE].entries) {
        const left = change.before[property];
        const right = change.after[property];
        if (!column.equals(left, right)) {
            return true;
        }
    }

    return false;
}

/** List the columns whose values differ between a row's images, comparing their canonical JSON. */
function changedColumns({ table, before, after }: RowChange): string[] {
    // compare each declared column, skipping columns that are identical on both sides
    const changed: string[] = [];
    for (const [property, column] of table[TABLE].entries) {
        const left = before === null ? undefined : before[property];
        const right = after === null ? undefined : after[property];
        if (!column.equals(left, right)) {
            changed.push(property);
        }
    }

    return changed;
}

/** Decide whether two rows have equal unique key values, comparing their canonical JSON. */
function sameKey(table: Table, key: UniqueKey, left: Row, right: Row): boolean {
    return keyOf(table, key, left) === keyOf(table, key, right);
}

/** Write a row's value of a unique key as canonical JSON of the key's encoded columns. */
function keyOf(table: Table, key: UniqueKey, row: Row): string {
    return canonicalize(
        table[TABLE].encode(
            Object.fromEntries(key.columns.map((column) => [column, row[column] ?? null])),
        ),
    );
}

/** Update rows by key from a JSON array of each row's key and changed values, in that order. */
function tupleUpdate(
    table: Table,
    key: readonly string[],
    changed: readonly string[],
    dialect: Dialect,
): Statement {
    return table[TABLE].statement(`update:${dialect}:${changed.join(",")}`, () => {
        // set each changed column from its element after the key's
        const definition = table[TABLE];
        const set = changed.map(
            (column, index) =>
                sql`${sql.identifier(definition.column(column).definition.name)} = ${elementValue(definition.column(column), key.length + index, dialect)}`,
        );
        const matches = key.map(
            (column, index) =>
                sql`${definition.column(column)} = ${elementValue(definition.column(column), index, dialect)}`,
        );

        return new Statement(
            (value) =>
                sql`UPDATE ${table} SET ${sql.join(set, sql`, `)} FROM ${jsonElements(value("tuples"), "wanted")} WHERE ${sql.join(matches, sql` AND `)}`,
        );
    });
}

/** Maximum concurrent PostgreSQL commits coalesced into one group-commit transaction. */
const MAX_COMMIT_GROUP = 32;

/** One queued PostgreSQL commit waiting to join a group-commit transaction. */
interface QueuedCommit {
    /** The database connection to commit through. */
    readonly database: DatabaseConnection;
    /** The change set to apply. */
    readonly changes: ChangeSet;
    /** The snapshot base position the reads were taken at. */
    readonly base: LogPosition;
    /** The read set to validate against concurrent commits. */
    readonly reads: ReadSet;
    /** Additional records to write inside the transaction. */
    readonly records: (transaction: DatabaseConnection) => Promise<void>;
    /** Resolve when this commit lands. */
    readonly resolve: () => void;
    /** Reject if this commit conflicts or fails. */
    readonly reject: (error: unknown) => void;
}

/** Coalesces concurrent PostgreSQL commits per database state into shared transactions. */
export class CommitGroup {
    /** Pending commits waiting for the next group-commit turn. */
    readonly #queue: QueuedCommit[] = [];
    /** Whether a group-commit transaction is currently in flight. */
    #isRunning = false;

    /** Enqueue one commit, starting the drain loop immediately when idle. */
    enqueue(item: Omit<QueuedCommit, "resolve" | "reject">): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            this.#queue.push({ ...item, resolve, reject });
            if (!this.#isRunning) {
                this.#isRunning = true;
                this.#drain().catch(() => undefined);
            }
        });
    }

    /** Drain queued commits in bounded batches until the queue empties. */
    async #drain(): Promise<void> {
        try {
            while (this.#queue.length > 0) {
                const batch = this.#queue.splice(0, MAX_COMMIT_GROUP);
                if (batch.length === 1) {
                    const sole = batch[0];
                    if (sole !== undefined) {
                        await this.#commitOne(sole);
                    }
                    continue;
                }
                await this.#commitBatch(batch);
            }
        } finally {
            this.#isRunning = false;
            if (this.#queue.length > 0) {
                this.#isRunning = true;
                this.#drain().catch(() => undefined);
            }
        }
    }

    /** Run a single commit through its standard isolated transaction path. */
    async #commitOne(item: QueuedCommit): Promise<void> {
        try {
            await item.changes.commitAlone(item.database, item.base, item.reads, item.records);
            item.resolve();
        } catch (error) {
            item.reject(error);
        }
    }

    /** Commit a batch of concurrent PostgreSQL commits inside one shared transaction. */
    async #commitBatch(batch: readonly QueuedCommit[]): Promise<void> {
        // run all non-conflicting commits in one shared PG transaction with one lock and fsync
        const leader = batch[0];
        if (leader === undefined) {
            return;
        }
        // prepare deferred constraint mode and per-commit outcome buckets
        const isDeferred = batch.some((item) => item.changes.isDeferred("postgresql"));
        const accepted: QueuedCommit[] = [];
        const rejected: { readonly item: QueuedCommit; readonly error: unknown }[] = [];

        // run all non-conflicting commits inside one shared transaction
        try {
            await leader.database.transaction(
                async (transaction) => {
                    // acquire the schema commit lock once for the whole group
                    const position = await transaction.log.lock();

                    // validate each commit's read set against the log and earlier accepted changes
                    const priorChanges: RowChange[] = [];
                    for (const item of batch) {
                        const conflict = priorChanges.find((change) => item.reads.touches(change));
                        if (conflict !== undefined) {
                            rejected.push({
                                item,
                                error: DatabaseError.of(
                                    "UPDATE_CONFLICT",
                                    `cannot commit table '${conflict.table[TABLE].sqlName}': changed concurrently`,
                                ),
                            });
                            continue;
                        }
                        try {
                            if (item.reads.tables.length > 0) {
                                await ChangeSet.requireCurrent(
                                    transaction,
                                    item.base,
                                    item.reads,
                                    position,
                                );
                            }
                            accepted.push(item);
                            priorChanges.push(...item.changes.changes);
                        } catch (error) {
                            rejected.push({ item, error });
                        }
                    }

                    // skip applying when every commit in the batch conflicted
                    if (accepted.length === 0) {
                        return;
                    }

                    // apply each accepted commit and stamp its log entries inside the shared TX
                    for (let index = 0; index < accepted.length; index++) {
                        const item = accepted[index];
                        if (item === undefined) {
                            continue;
                        }
                        await item.changes.apply(transaction);
                        await item.records(transaction);
                        if (index < accepted.length - 1) {
                            await transaction.driver.transaction?.identity.flushGroup();
                        }
                    }
                },
                {
                    ...(isDeferred ? { constraints: "deferred" as const } : {}),
                    isolationLevel: "read committed",
                },
            );

            // settle every accepted and conflicted commit
            for (const item of accepted) {
                item.resolve();
            }
            for (const { item, error } of rejected) {
                item.reject(error);
            }
        } catch {
            // isolate any non-conflict failure by retrying each commit individually
            for (const item of batch) {
                await this.#commitOne(item);
            }
        }
    }
}
