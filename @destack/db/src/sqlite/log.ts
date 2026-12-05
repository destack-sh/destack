import type { ChangeDescription } from "../log/description.ts";
import { literal, quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import {
    createEpoch,
    LOG,
    LOG_EPOCH,
    LOG_ACTOR,
    LOG_START,
    LOG_TRANSACTION,
    type LogDialect,
} from "../log/schema.ts";

/** The most arguments of a SQLite function call before 3.48, as Bun and Durable Objects build. */
const FUNCTION_ARGUMENT_LIMIT = 127;

/** The most key and value pairs of one JSON function call. */
const JSON_PAIR_LIMIT = Math.floor((FUNCTION_ARGUMENT_LIMIT - 1) / 2);

/** The SQLite log: its tables and a table's change triggers. */
export const sqliteLog: LogDialect = {
    create: (namespace) => createSQLiteLog(namespace),
    install: (table, description, namespace) =>
        sqliteLogTriggers(table, description, (name) => quote(relation(name, namespace))),
    remove: (table) =>
        ["insert", "update", "move", "delete"].map(
            (suffix) => `DROP TRIGGER IF EXISTS ${quote(`${table}__change_${suffix}`)}`,
        ),
};

/** Create the SQLite log, log start and transaction identity within the database's namespace. */
function createSQLiteLog(namespace?: string): readonly string[] {
    const name = (table: string) => quote(relation(table, namespace));
    const log = name(LOG);

    return [
        `CREATE TABLE IF NOT EXISTS ${log} (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            "transaction" TEXT NOT NULL,
            "table" TEXT NOT NULL,
            key TEXT NOT NULL,
            operation TEXT NOT NULL,
            "row" TEXT NOT NULL,
            previous TEXT,
            scope TEXT NOT NULL,
            retention TEXT NOT NULL,
            changed_at INTEGER NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_compaction`)} ON ${log}(retention, changed_at)`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_scope`)} ON ${log}(scope, sequence)`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_table`)} ON ${log}("table", sequence)`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_transaction_sequence`)} ON ${log}("transaction", sequence)`,
        `CREATE TABLE IF NOT EXISTS ${name(LOG_START)} (
            "table" TEXT PRIMARY KEY,
            sequence INTEGER NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS ${name(LOG_TRANSACTION)} (
            slot INTEGER PRIMARY KEY CHECK (slot = 1),
            id TEXT NOT NULL,
            changed_at INTEGER NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS ${name(LOG_ACTOR)} (
            "transaction" TEXT PRIMARY KEY,
            actor TEXT NOT NULL
        )`,
        ...createEpoch(namespace),
    ];
}

/** Generate the SQLite triggers recording a table's changes under its SQL name. */
function sqliteLogTriggers(
    target: string,
    description: ChangeDescription,
    name: (table: string) => string,
): string[] {
    // abort a change outside a transaction, and of a table taking the database's scope while the database has none
    const table = quote(target);
    const stamped = `SELECT RAISE(ABORT, ${literal(`a logged write of ${description.table} runs outside a transaction: run it in a transaction`)}) WHERE NOT EXISTS (SELECT 1 FROM ${name(LOG_TRANSACTION)} WHERE slot = 1);`;
    const scoped =
        description.scope === undefined
            ? `${stamped}
            SELECT RAISE(ABORT, ${literal(`the database has no scope for the rows of ${description.table}`)}) WHERE ${databaseScope(name)} IS NULL;`
            : stamped;

    // tell updates from key or scope changes
    const changed = anyChanged(description.compared);
    const moved = anyChanged([
        ...description.key,
        ...(description.scope === undefined ? [] : [description.scope]),
    ]);
    const prefix = `${target}__change`;

    // log only the insertions of an append-only table, refusing its updates and leaving its deletions unlogged
    const insert = `CREATE TRIGGER ${quote(`${prefix}_insert`)} AFTER INSERT ON ${table} BEGIN
            ${scoped}
            ${logEntry(description, "'insert'", "NEW", name)}
        END`;
    if (description.appendOnly === true) {
        return [
            insert,
            `CREATE TRIGGER ${quote(`${prefix}_update`)} BEFORE UPDATE ON ${table} BEGIN
                SELECT RAISE(ABORT, ${literal(`append-only table: ${description.table}`)});
            END`,
        ];
    }

    // record a key or scope change as a deletion and an insertion
    return [
        `CREATE TRIGGER ${quote(`${prefix}_insert`)} AFTER INSERT ON ${table} BEGIN
            ${scoped}
            ${logEntry(description, "'insert'", "NEW", name)}
        END`,
        `CREATE TRIGGER ${quote(`${prefix}_update`)} AFTER UPDATE ON ${table} WHEN (${changed}) AND NOT (${moved}) BEGIN
            ${scoped}
            ${logEntry(description, "'update'", "NEW", name, previousValues(description))}
        END`,
        `CREATE TRIGGER ${quote(`${prefix}_move`)} AFTER UPDATE ON ${table} WHEN ${moved} BEGIN
            ${scoped}
            ${logEntry(description, "'delete'", "OLD", name)}
            ${logEntry(description, "'insert'", "NEW", name)}
        END`,
        `CREATE TRIGGER ${quote(`${prefix}_delete`)} AFTER DELETE ON ${table} BEGIN
            ${scoped}
            ${logEntry(description, "'delete'", "OLD", name)}
        END`,
    ];
}

/** Insert one log entry of a row image. */
function logEntry(
    description: ChangeDescription,
    operation: string,
    source: "NEW" | "OLD",
    name: (table: string) => string,
    prior = "NULL",
): string {
    // read the transaction and the time its connection's clock stamped on it
    const transaction = `(SELECT id FROM ${name(LOG_TRANSACTION)} WHERE slot = 1)`;
    const now = `(SELECT changed_at FROM ${name(LOG_TRANSACTION)} WHERE slot = 1)`;

    return `INSERT INTO ${name(LOG)} ("transaction", "table", key, operation, "row", previous, scope, retention, changed_at)
            SELECT
                ${transaction},
                ${literal(description.table)},
                ${recordedKey(description, source)},
                ${operation},
                ${recordedRow(description, source)},
                ${prior},
                ${rowScope(description, source, name)},
                ${literal(description.retention)},
                ${now};`;
}

/** Read a recorded column of a row image as JSON takes it. */
function recordedValue(
    description: ChangeDescription,
    source: "NEW" | "OLD",
    name: string,
): string {
    const column = `${source}.${quote(name)}`;
    // read an exact number as text
    if (description.exact.includes(name)) {
        return `CAST(${column} AS TEXT)`;
    }
    // read bytes as hexadecimal text
    else if (description.binary.includes(name)) {
        return `CASE WHEN ${column} IS NULL THEN NULL ELSE lower(hex(${column})) END`;
    }
    // read any other value as it is
    else {
        return column;
    }
}

/** Encode a row image's key as a JSON array. */
function recordedKey(description: ChangeDescription, source: "NEW" | "OLD"): string {
    const values = description.key.map((name) => recordedValue(description, source, name));

    return `json_array(${values.join(", ")})`;
}

/** Encode a row image's recorded columns as a JSON object. */
function recordedRow(description: ChangeDescription, source: "NEW" | "OLD"): string {
    // build the first group within the argument limit as an object
    const [first = [], ...rest] = chunks(description.columns, JSON_PAIR_LIMIT);
    const value = (name: string) => recordedValue(description, source, name);
    const pairs = first.map((name) => `${literal(name)}, ${value(name)}`);

    // insert each later group by path, keeping nulls, which a merge patch drops
    return rest.reduce(
        (merged, chunk) =>
            `json_insert(${merged}, ${chunk.map((name) => `${literal(`$."${name.replaceAll('"', '\\"')}"`)}, ${value(name)}`).join(", ")})`,
        `json_object(${pairs.join(", ")})`,
    );
}

/** Encode each changed column's old value as a JSON object. */
function previousValues(description: ChangeDescription): string {
    const pairs = description.columns.map(
        (name) =>
            `CASE WHEN NEW.${quote(name)} IS NOT OLD.${quote(name)} THEN ${literal(`$."${name.replaceAll('"', '\\"')}"`)} ELSE '$.__unchanged' END, ${recordedValue(description, "OLD", name)}`,
    );
    const inserted = chunks(pairs, JSON_PAIR_LIMIT).reduce(
        (merged, chunk) => `json_insert(${merged}, ${chunk.join(", ")})`,
        "json_object()",
    );

    return `json_remove(${inserted}, '$.__unchanged')`;
}

/** Read a row image's scope. */
function rowScope(
    description: ChangeDescription,
    source: "NEW" | "OLD",
    name: (table: string) => string,
): string {
    return description.scope === undefined
        ? databaseScope(name)
        : `CAST(${source}.${quote(description.scope)} AS TEXT)`;
}

/** Read the database's scope. */
function databaseScope(name: (table: string) => string): string {
    return `(SELECT scope FROM ${name(LOG_EPOCH)} WHERE slot = 1)`;
}

/** Match a row whose columns changed in any of some columns. */
function anyChanged(names: readonly string[]): string {
    return names.map((name) => `NEW.${quote(name)} IS NOT OLD.${quote(name)}`).join(" OR ");
}

/** Split values into groups within the argument limit. */
function chunks<Value>(values: readonly Value[], size: number): Value[][] {
    const groups: Value[][] = [];
    for (let start = 0; start < values.length; start += size) {
        groups.push(values.slice(start, start + size));
    }

    return groups;
}
