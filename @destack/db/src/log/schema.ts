import { TABLE, type Table } from "../table/table.ts";
import type { Column } from "../table/column.ts";
import type { ChangeDescription } from "./description.ts";
import { DatabaseError } from "../error/error.ts";
import { literal, quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import { DATABASE_FORMAT } from "./format.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { Duration, Retention } from "@destack/schema";

/** How long a log retains windowed changes, after which a reader lists the tables again. */
export const LOG_WINDOW_MILLISECONDS = Duration.milliseconds(Retention.week);

// NOTE #Performance: PgQ positions over a ticker's snapshots would remove the log's commit lock
/** The advisory lock class serialising a PostgreSQL log's commits, keyed by the log's schema. */
export const COMMIT_LOCK = 471_026_381;

/** The SQL name of the database's log. */
export const LOG = "__destack_log";

/** The SQL name of each table's log start: how far its windowed changes are compacted. */
export const LOG_START = "__destack_log_start";

/** The SQL name of each table's history start: the sequence from which its history is complete. */
export const HISTORY_START = "__destack_history_start";

/** The SQL name of the readers' checkpoints: position, tables, retention and job wakes. */
export const LOG_CHECKPOINT = "__destack_log_checkpoint";

/** The SQL name of the log's identity row. */
export const LOG_EPOCH = "__destack_log_epoch";

/** The SQL name of the replica write marker, set while a replica's transaction writes. */
export const LOG_REPLICA = "__destack_log_replica";

/** The SQL name of a replicated table's column marking the rows a replica wrote. */
export const REPLICA_COLUMN = "is_replica";

/** The transaction-local setting marking an open database transaction for change triggers. */
export const TRANSACTION_SETTING = "destack.transaction";

/** The log's tables, which have no change triggers. */
export const LOG_TABLES: readonly string[] = [
    LOG,
    LOG_START,
    HISTORY_START,
    LOG_CHECKPOINT,
    LOG_EPOCH,
    LOG_REPLICA,
];

/** The channel name of logged commits. */
export const LOG_TOPIC = "log";

/** The prefix of the PostgreSQL notification channels of a database's connections. */
export const CHANNEL_PREFIX = "destack_";

/** The prefix of a PostgreSQL schema's channel of logged commits, ended by the schema's hash. */
export const LOG_CHANNEL = `${CHANNEL_PREFIX}${LOG_TOPIC}`;

/** Describe the columns a table's change triggers record, absent for unlogged tables. */
export function describeLog(table: Table): ChangeDescription | undefined {
    // skip unlogged tables
    const definition = table[TABLE];
    if (definition.retention === "none") {
        return undefined;
    }

    // file each change under the row's scope, or the database's for a table without one
    const scope = definition.columns["scope"];
    if (scope?.definition.nullable === true) {
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `logged table has an optional scope column: '${definition.name}'`,
        );
    }

    // record every column but sensitive ones under a key without binary columns
    const columns = Object.values(definition.columns).map((column) => column.definition);
    const logged = table[TABLE].logged;
    const recorded = Object.values(logged).map((column) => column.definition);
    const unlogged = definition.key.find(
        (property) =>
            !Object.hasOwn(logged, property) ||
            definition.column(property).definition.kind === "binary",
    );
    if (unlogged !== undefined) {
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `logged key column is binary or sensitive: '${definition.name}.${unlogged}'`,
        );
    }

    return {
        table: definition.sqlName,
        retention: definition.retention,
        ...(definition.isAppendOnly ? { appendOnly: true as const } : {}),
        key: loggedKey(table).map((column) => column.definition.name),
        columns: recorded.map((column) => column.name),
        exact: recorded
            .filter((column) => column.kind === "bigint" || column.kind === "numeric")
            .map((column) => column.name),
        binary: recorded.filter((column) => column.kind === "binary").map((column) => column.name),
        compared: columns.map((column) => column.name),
        ...(scope === undefined ? {} : { scope: scope.definition.name }),
    };
}

/** Read a logged table's primary key columns in key order. */
export function loggedKey(table: Table): readonly Column[] {
    // require a key
    const columns = table[TABLE].key.map((property) => table[TABLE].column(property));
    if (columns.length === 0) {
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `logged table '${table[TABLE].sqlName}' has no primary key: declare its changes as "none"`,
        );
    }

    return columns;
}

/** Whether a SQLite database keeps its change log on disk or in session-scoped memory. */
export type LogDurability = "durable" | "session";

/** Create the log's identity row table once. */
export function createEpochOnly(namespace?: string): string {
    const name = quote(relation(LOG_EPOCH, namespace));

    return `CREATE TABLE IF NOT EXISTS ${name} (
            slot INTEGER PRIMARY KEY CHECK (slot = 1),
            log TEXT NOT NULL,
            epoch TEXT NOT NULL,
            format TEXT NOT NULL,
            scope TEXT
        )`;
}

/** Create the log's checkpoint, replica marker and epoch tables once. */
export function createEpoch(namespace?: string, isSession = false): readonly string[] {
    const name = (table: string) => quote(relation(table, namespace));
    const table = isSession ? "TEMP TABLE" : "TABLE";

    return [
        `CREATE ${table} IF NOT EXISTS ${name(LOG_CHECKPOINT)} (
            name TEXT PRIMARY KEY,
            sequence BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            tables TEXT NOT NULL,
            claim BIGINT,
            claimed_at BIGINT,
            wakes TEXT NOT NULL DEFAULT '{}',
            CHECK ((claim IS NULL) = (claimed_at IS NULL))
        )`,
        `CREATE ${table} IF NOT EXISTS ${name(LOG_REPLICA)} (
            slot INTEGER PRIMARY KEY CHECK (slot = 1)
        )`,
        ...(isSession ? [] : [createEpochOnly(namespace)]),
    ];
}

/** Start the log once at a first epoch in its owner's scope, and write the present format. */
export function insertEpoch(epoch: string, scope: string, namespace?: string): string {
    const table = quote(relation(LOG_EPOCH, namespace));

    return `INSERT INTO ${table} (slot, log, epoch, format, scope)
        VALUES (1, ${literal(epoch)}, ${literal(epoch)}, ${literal(DATABASE_FORMAT.tag)}, ${literal(scope)})
        ON CONFLICT (slot) DO UPDATE SET format = excluded.format`;
}

/** Start the history of a table that has rows at the log's head, where its triggers change. */
export function startHistory(
    log: ChangeDescription,
    isLogged: boolean,
    namespace?: string,
): string[] {
    // start an unlogged table's log there too, as it lacks every earlier change
    const name = (table: string) => quote(relation(table, namespace));
    const starts = isLogged ? [HISTORY_START] : [LOG_START, HISTORY_START];

    return starts.map(
        (start) => `INSERT INTO ${name(start)} ("table", sequence)
            SELECT ${literal(log.table)}, COALESCE(max(head.sequence), 0) FROM (
                SELECT max(sequence) AS sequence FROM ${name(LOG)} WHERE kind = 'commit'
                UNION ALL SELECT max(sequence) FROM ${name(LOG_START)}
            ) AS head
            WHERE TRUE
            ON CONFLICT ("table") DO UPDATE SET sequence = excluded.sequence`,
    );
}

/** Start the log of a table after every change so far, the open transaction's too. */
export function startLog(table: string, dialect: Dialect, namespace?: string): string[] {
    // number PostgreSQL's staged changes as the commit will, under its lock
    const name = (each: string) => quote(relation(each, namespace));
    const isStaged = dialect === "postgresql";
    const last = isStaged
        ? `SELECT last_value + CASE WHEN is_called THEN 1 ELSE 0 END + (SELECT count(*) FROM ${name(`${LOG}_staged`)}(0)) AS sequence FROM ${name(`${LOG}_sequence`)}`
        : `SELECT max(sequence) AS sequence FROM ${name(LOG)} UNION ALL SELECT max(sequence) FROM ${name(LOG_START)}`;

    return [
        ...(isStaged
            ? [`SELECT pg_advisory_xact_lock(${COMMIT_LOCK}, hashtext(current_schema()))`]
            : []),
        ...[LOG_START, HISTORY_START].map(
            (start) => `INSERT INTO ${name(start)} ("table", sequence)
            SELECT ${literal(table)}, COALESCE(max(head.sequence), 0) FROM (${last}) AS head
            WHERE TRUE
            ON CONFLICT ("table") DO UPDATE SET sequence = excluded.sequence`,
        ),
    ];
}

/** The cache key of each dialect's change triggers: a raise reinstalls triggers. */
const LOG_TRIGGER_KEYS: Readonly<Record<Dialect, number>> = {
    sqlite: 9,
    postgresql: 9,
};

/** Read the cache key of a dialect's change triggers. */
export function logTriggerKey(dialect: Dialect): number {
    return LOG_TRIGGER_KEYS[dialect];
}

/** The log of one dialect: its tables, which DATABASE_FORMAT covers, and its change triggers. */
export interface LogDialect {
    /** Create the log's tables and functions once within the database's namespace. */
    readonly create: (namespace?: string) => readonly string[];
    /** Generate the triggers on a table's relation recording its changes under its SQL name. */
    readonly install: (
        table: string,
        description: ChangeDescription,
        namespace?: string,
    ) => string[];
    /** Remove the triggers on a table's relation recording its changes. */
    readonly remove: (table: string) => string[];
}
