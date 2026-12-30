import type { ChangeDescription } from "../log/description.ts";
import { literal, quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import {
    createEpoch,
    LOG,
    LOG_CHECKPOINT,
    LOG_EPOCH,
    LOG_REPLICA,
    LOG_START,
    HISTORY_START,
    type LogDialect,
} from "../log/schema.ts";

/** The most arguments of a SQLite function call (SQLITE_MAX_FUNCTION_ARG in Bun's SQLite build). */
const FUNCTION_ARGUMENT_LIMIT = 127;

/** The most key and value pairs of one JSON function call. */
const JSON_PAIR_LIMIT = Math.floor((FUNCTION_ARGUMENT_LIMIT - 1) / 2);

/** The trigger suffixes a logged SQLite table installs. */
const TRIGGER_SUFFIXES = ["insert", "update", "move", "delete"] as const;

/** The SQLite log: its tables and a table's change triggers. */
export const sqliteLog: LogDialect = {
    triggerCacheKey: 9,
    create: (namespace) => createSQLiteLog(namespace),
    install: (table, description, namespace) =>
        sqliteLogTriggers(table, description, (name) => quote(relation(name, namespace))),
    remove: (table) =>
        TRIGGER_SUFFIXES.map(
            (suffix) => `DROP TRIGGER IF EXISTS ${quote(`${table}__change_${suffix}`)}`,
        ),
};

/** A connection's lazy SQLite log triggers, created on each table's first write. */
export class SqliteTriggerLog {
    /** The schema of the logged tables, absent for the main one. */
    readonly #namespace: string | undefined;

    /** The tables without triggers yet, by SQL name. */
    readonly #lazy: Map<string, ChangeDescription>;

    /** The tables whose TEMP triggers are installed on this connection, by SQL name. */
    readonly #installed = new Set<string>();

    /** Whether a session-scoped log has created its TEMP tables and renewed its epoch. */
    isStarted = false;

    /** Whether some triggers wait for a commit to keep them. */
    #isUnchecked = false;

    /** Start with every table's triggers missing. */
    constructor(logs: ReadonlyMap<string, ChangeDescription>, namespace: string | undefined) {
        this.#lazy = new Map(logs);
        this.#namespace = namespace;
    }

    /** The statements that create the log's TEMP tables. */
    get tables(): readonly string[] {
        return createSQLiteLog(this.#namespace, true);
    }

    /** Whether every table has its triggers. */
    get isComplete(): boolean {
        return this.#lazy.size === 0;
    }

    /** Whether some triggers wait for a commit to keep them. */
    get isUnchecked(): boolean {
        return this.#isUnchecked;
    }

    /** Register logged tables whose TEMP triggers will be created on first write. */
    add(logs: ReadonlyMap<string, ChangeDescription>, isReset = false): void {
        for (const [table, description] of logs) {
            if (isReset) {
                this.#installed.delete(table);
                this.#lazy.set(table, description);
            } else if (!this.#installed.has(table)) {
                this.#lazy.set(table, description);
            }
        }
    }

    /** Drop installed TEMP triggers for tables whose schema is changing. */
    drop(tables: Iterable<string>): readonly string[] {
        const statements: string[] = [];
        for (const table of tables) {
            if (this.#installed.delete(table)) {
                const name = relation(table, this.#namespace);
                for (const suffix of TRIGGER_SUFFIXES) {
                    statements.push(
                        `DROP TRIGGER IF EXISTS temp.${quote(`${name}__change_${suffix}`)}`,
                    );
                }
            }
        }

        return statements;
    }

    /** Capture the current lazy and installed trigger sets before a migration. */
    snapshot(): {
        readonly lazy: Map<string, ChangeDescription>;
        readonly installed: Set<string>;
        readonly isUnchecked: boolean;
    } {
        return {
            lazy: new Map(this.#lazy),
            installed: new Set(this.#installed),
            isUnchecked: this.#isUnchecked,
        };
    }

    /** Restore lazy and installed trigger sets after a rolled back migration. */
    restore(saved: {
        readonly lazy: ReadonlyMap<string, ChangeDescription>;
        readonly installed: ReadonlySet<string>;
        readonly isUnchecked: boolean;
    }): void {
        // restore both sets and the unchecked flag
        this.#lazy.clear();
        for (const [table, description] of saved.lazy) {
            this.#lazy.set(table, description);
        }
        this.#installed.clear();
        for (const table of saved.installed) {
            this.#installed.add(table);
        }
        this.#isUnchecked = saved.isUnchecked;
    }

    /** Forget dropped tables so their triggers are not created. */
    remove(tables: Iterable<string>): void {
        for (const table of tables) {
            this.#lazy.delete(table);
            this.#installed.delete(table);
        }
    }

    /** Require the declaration of written tables, as the log misses their changes without it. */
    require(tables: Iterable<string>, unlogged: ReadonlySet<string>): void {
        for (const table of tables) {
            const isKnown = this.#installed.has(table) || this.#lazy.has(table);
            if (!isKnown && !unlogged.has(table)) {
                throw new TypeError(`cannot write table '${table}': not declared`);
            }
        }
    }

    /** Create the missing triggers of some tables, as statements to run before a write. */
    create(tables: Iterable<string>, existing?: ReadonlySet<string>): readonly string[] {
        // write each missing table's triggers, skipping tables absent from sqlite_schema when filtered
        const name = (table: string) => quote(relation(table, this.#namespace));
        const statements = [...tables].flatMap((table) => {
            // skip tables absent from sqlite_schema or without a pending trigger
            const target = relation(table, this.#namespace);
            if (existing !== undefined && !existing.has(target)) {
                return [];
            }
            const log = this.#lazy.get(table);

            return log === undefined ? [] : sqliteLogTriggers(target, log, name, true);
        });

        // check them at the next commit
        this.#isUnchecked ||= statements.length > 0;

        return statements;
    }

    /** Forget the tables with triggers, by the tables SQLite lists after a commit. */
    check(listed: ReadonlySet<string>): void {
        for (const table of this.#lazy.keys()) {
            if (listed.has(relation(table, this.#namespace))) {
                this.#lazy.delete(table);
                this.#installed.add(table);
            }
        }
        this.#isUnchecked = false;
    }
}

/** Drop durable SQLite log tables when a database switches to session-scoped logging. */
export function dropDurableLog(namespace?: string): readonly string[] {
    return [LOG, LOG_START, HISTORY_START, LOG_CHECKPOINT, LOG_REPLICA].map(
        (table) => `DROP TABLE IF EXISTS ${quote(relation(table, namespace))}`,
    );
}

/** Create the SQLite log and its log start within the database's namespace. */
function createSQLiteLog(namespace?: string, isSession = false): readonly string[] {
    // qualify each table name and switch to TEMP tables for session logs
    const name = (table: string) => quote(relation(table, namespace));
    const table = isSession ? "TEMP TABLE" : "TABLE";
    const log = name(LOG);

    return [
        `CREATE ${table} IF NOT EXISTS ${log} (
            sequence INTEGER PRIMARY KEY,
            "transaction" TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('begin', 'change', 'commit')),
            "table" TEXT,
            key TEXT,
            operation TEXT,
            "row" TEXT,
            previous TEXT,
            scope TEXT,
            retention TEXT,
            changed_at INTEGER NOT NULL,
            actor TEXT,
            after TEXT,
            caller TEXT,
            request TEXT,
            results TEXT,
            steps TEXT
        )`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_scope`)} ON ${log}(scope, sequence)`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_table`)} ON ${log}("table", sequence, changed_at, retention) WHERE kind = 'change'`,
        `CREATE INDEX IF NOT EXISTS ${name(`${LOG}_history`)} ON ${log}("table", key, sequence) WHERE kind = 'change' AND retention = 'history'`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${name(`${LOG}_request`)} ON ${log} (caller, request) WHERE request IS NOT NULL`,
        ...[LOG_START, HISTORY_START].map(
            (start) => `CREATE ${table} IF NOT EXISTS ${name(start)} (
            "table" TEXT PRIMARY KEY,
            sequence INTEGER NOT NULL
        )`,
        ),
        ...createEpoch(namespace, isSession),
    ];
}

/** Generate the SQLite triggers recording a table's changes under its SQL name. */
function sqliteLogTriggers(
    target: string,
    description: ChangeDescription,
    name: (table: string) => string,
    isSession = false,
): string[] {
    // abort a change outside a transaction or without the database's scope
    const table = isSession ? `main.${quote(target)}` : quote(target);
    const trigger = isSession ? "TEMP TRIGGER IF NOT EXISTS" : "TRIGGER";
    const stamped = `SELECT RAISE(ABORT, ${outsideMessage(description)}) WHERE NOT EXISTS (SELECT 1 FROM ${name(LOG)} WHERE sequence = (SELECT max(sequence) FROM ${name(LOG)}) AND kind IN ('begin', 'change'));`;
    const scoped =
        description.scope === undefined
            ? `${stamped}
            SELECT RAISE(ABORT, ${unscopedMessage(description)}) WHERE ${databaseScope(name)} IS NULL;`
            : stamped;

    // name the triggers after the table
    const prefix = `${target}__change`;

    // log only the insertions of an append-only table, refusing its updates and leaving its deletions unlogged
    const insert = `CREATE ${trigger} ${quote(`${prefix}_insert`)} AFTER INSERT ON ${table} BEGIN
            ${scoped}
            ${logEntry(description, "'insert'", "NEW", name)}
        END`;
    if (description.appendOnly === true) {
        return [
            insert,
            `CREATE ${trigger} ${quote(`${prefix}_update`)} BEFORE UPDATE ON ${table} BEGIN
                SELECT RAISE(ABORT, ${literal(`append-only table: ${description.table}`)});
            END`,
        ];
    }

    // log an update that changed a column with its old values, and a key or scope change as a deletion and an insertion
    return [
        insert,
        `CREATE ${trigger} ${quote(`${prefix}_update`)} AFTER UPDATE ON ${table} BEGIN
            ${logUpdate(description, name)}
        END`,
        `CREATE ${trigger} ${quote(`${prefix}_delete`)} AFTER DELETE ON ${table} BEGIN
            ${scoped}
            ${logEntry(description, "'delete'", "OLD", name)}
        END`,
    ];
}

/** Insert the log entries of an update that changed a column, testing each column once. */
function logUpdate(description: ChangeDescription, name: (table: string) => string): string {
    // read the new row once, and the old row of a move's deletion as the new row with the old values
    const row = `(SELECT ${recordedRow(description, "NEW")} AS new) AS image`;
    const old = `(SELECT json_group_object(row.key, CASE WHEN was.key IS NULL THEN row.value ELSE was.value END) FROM json_each(image.new) AS row LEFT JOIN json_each(change.previous) AS was ON was.key = row.key)`;

    // abort a change outside a transaction or without the database's scope, leaving an update that changes nothing alone
    const opened = `CASE WHEN open.kind IN ('begin', 'change') THEN open."transaction" ELSE RAISE(ABORT, ${outsideMessage(description)}) END`;
    const scope =
        description.scope === undefined
            ? `coalesce(${databaseScope(name)}, RAISE(ABORT, ${unscopedMessage(description)}))`
            : moveSide(rowScope(description, "OLD", name), rowScope(description, "NEW", name));

    return `INSERT INTO ${name(LOG)} ("transaction", kind, "table", key, operation, "row", previous, scope, retention, changed_at)
            SELECT
                ${opened},
                'change',
                ${literal(description.table)},
                ${moveSide(recordedKey(description, "OLD"), recordedKey(description, "NEW"))},
                CASE WHEN NOT change.moved THEN 'update' WHEN step.number = 1 THEN 'delete' ELSE 'insert' END,
                ${moveSide(old, "image.new")},
                CASE WHEN change.moved THEN NULL ELSE change.previous END,
                ${scope},
                ${literal(description.retention)},
                open.changed_at
            FROM ${changedValues(description)} AS change
                CROSS JOIN ${row}
                CROSS JOIN (SELECT 1 AS number UNION ALL SELECT 2) AS step
                LEFT JOIN ${openEntry(name)} AS open ON 1
            WHERE change.is_changed AND (step.number = 1 OR change.moved)
            ORDER BY step.number;`;
}

/** Select the open transaction's last entry. */
function openEntry(name: (table: string) => string): string {
    return `(SELECT "transaction", kind, changed_at FROM ${name(LOG)} WHERE sequence = (SELECT max(sequence) FROM ${name(LOG)}))`;
}

/** Write the refusal of a logged write outside a transaction as a SQL literal. */
function outsideMessage(description: ChangeDescription): string {
    return literal(
        `a logged write of ${description.table} runs outside a transaction: run it in a transaction`,
    );
}

/** Write the refusal of a row without the database's scope as a SQL literal. */
function unscopedMessage(description: ChangeDescription): string {
    return literal(`the database has no scope for the rows of ${description.table}`);
}

/** Take an old row's value for a move's deletion, its first entry, and the new row's otherwise. */
function moveSide(old: string, current: string): string {
    return `CASE WHEN change.moved AND step.number = 1 THEN ${old} ELSE ${current} END`;
}

/** Insert one log entry of a row image. */
function logEntry(
    description: ChangeDescription,
    operation: string,
    source: "NEW" | "OLD",
    name: (table: string) => string,
): string {
    return `INSERT INTO ${name(LOG)} ("transaction", kind, "table", key, operation, "row", previous, scope, retention, changed_at)
            SELECT
                open."transaction",
                'change',
                ${literal(description.table)},
                ${recordedKey(description, source)},
                ${operation},
                ${recordedRow(description, source)},
                NULL,
                ${rowScope(description, source, name)},
                ${literal(description.retention)},
                open.changed_at
            FROM ${openEntry(name)} AS open;`;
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

/** Select whether an update changed a column, the changed old values, and whether it moved. */
function changedValues(description: ChangeDescription): string {
    // list each column's name, its recorded old value and whether it changed, testing each once
    const recorded = new Set(description.columns);
    const moving = [
        ...description.key,
        ...(description.scope === undefined ? [] : [description.scope]),
    ];
    const rows = description.compared.map((name) => {
        const isChanged = `NEW.${quote(name)} IS NOT OLD.${quote(name)}`;
        const value = recorded.has(name) ? recordedValue(description, "OLD", name) : "NULL";

        return `(${literal(name)}, ${value}, ${isChanged}, ${recorded.has(name) ? 1 : 0})`;
    });

    return `(WITH compared(name, value, is_changed, is_recorded) AS (VALUES ${rows.join(", ")})
                SELECT
                    max(is_changed) AS is_changed,
                    coalesce(json_group_object(name, value) FILTER (WHERE is_changed AND is_recorded), json_object()) AS previous,
                    coalesce(max(is_changed) FILTER (WHERE name IN (${moving.map((each) => literal(each)).join(", ")})), 0) AS moved
                FROM compared)`;
}

/** Encode a row image's recorded columns as a JSON object. */
function recordedRow(description: ChangeDescription, source: "NEW" | "OLD"): string {
    // build the first group within the argument limit as an object
    const [first = [], ...rest] = chunks(description.columns, JSON_PAIR_LIMIT);
    const value = (name: string) => recordedValue(description, source, name);
    const pairs = first.map((name) => `${literal(name)}, ${value(name)}`);

    // insert each later group by path, keeping nulls, which a merge patch drops
    const inserted = (chunk: readonly string[]) =>
        chunk.map((name) => `${jsonPath(name)}, ${value(name)}`).join(", ");

    return rest.reduce(
        (merged, chunk) => `json_insert(${merged}, ${inserted(chunk)})`,
        `json_object(${pairs.join(", ")})`,
    );
}

/** Write a column's JSON path as a SQL literal, quoting its name. */
function jsonPath(name: string): string {
    return literal(`$."${name.replaceAll('"', '\\"')}"`);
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

/** Split values into groups within the argument limit. */
function chunks<Value>(values: readonly Value[], size: number): Value[][] {
    const groups: Value[][] = [];
    for (let start = 0; start < values.length; start += size) {
        groups.push(values.slice(start, start + size));
    }

    return groups;
}
