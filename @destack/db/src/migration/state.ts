import { canonicalize, JsonValue, present, schema, Version } from "@destack/schema";
import { Expression } from "../expression/expression.ts";
import { PackageVersion, type PackageId } from "@destack/package";
import { TABLE, Table } from "../table/table.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import {
    type ConstraintDescription,
    describeColumn,
    describeTable,
    type IndexDescription,
    TableDescription,
} from "../table/description.ts";
import { ChangeDescription } from "../log/description.ts";
import { AggregateDescription } from "../aggregate/description.ts";
import { BlobDescription } from "../blob/description.ts";
import { DependentDescription } from "../dependent/description.ts";
import { dialectSQL, inline, placed, sql } from "../sql/index.ts";
import { boundedName, qualify, relation } from "../table/namespace.ts";
import { DATABASE_FORMAT, STAMP, STATE } from "../log/format.ts";
import {
    describeLog,
    LOG,
    LOG_EPOCH,
    loggedKey,
    logTriggerKey,
    REPLICA_COLUMN,
} from "../log/schema.ts";
import { integer } from "../table/column.ts";
import { literal, quote } from "../dialect/quote.ts";
import { DatabaseError } from "../error/error.ts";
import { LogColumn } from "../log/position.ts";
import { FULL_TEXT_CACHE_KEY } from "../search/fulltext.ts";

import { MultikeyIndexDescription } from "../multikey/description.ts";
import { expandMultikeyIndexes } from "../multikey/multikey.ts";

/** The applied time column, a big integer PostgreSQL reads as text. */
const appliedTime = schema.unknown().transform((value) => LogColumn.integer(value));

/** A foreign key as the database stores it. */
type ForeignKeyDescription = Extract<ConstraintDescription, { readonly kind: "foreignKey" }>;

/** A managed table as declared or applied. */
export const TableState = schema.object({
    /** The package release declaring the table. */
    package: PackageVersion,
    /** The table's columns, keys, indexes and checks. */
    table: TableDescription,
    /** Each column's property by SQL name, its SQL name for a column the database adds. */
    properties: schema.record(schema.string(), schema.string()),
    /** Whether the declaration replicates the table from the package that owns it. */
    isReplicated: schema.literal(true).exactOptional(),
    /** The columns the change triggers record, absent for unlogged tables. */
    log: ChangeDescription.exactOptional(),
    /** The key of the change triggers the table has, absent for an unlogged table. */
    logTriggerKey: schema.number().exactOptional(),
    /** Which rows a restore writes, absent for all. */
    restore: schema.enum(["missing", "owned", "history", "none"]).exactOptional(),
    /** The table's multikey indexes. */
    multikeyIndexes: schema.array(MultikeyIndexDescription).exactOptional(),
    // TODO #Cleanup: drop once every database applied a state without aggregates
    /** The aggregates an earlier release kept on the table, whose triggers a migration drops. */
    aggregates: schema.array(AggregateDescription).exactOptional(),
    /** The rows of other tables referencing this table's rows. */
    dependents: schema.array(DependentDescription).exactOptional(),
    /** What each blob column does by SQL name, absent where an earlier engine applied the table. */
    blobs: schema.record(schema.string(), BlobDescription).exactOptional(),
    /** The sensitive columns by SQL name whose values a space's file has, absent for none. */
    sensitive: schema.record(schema.string(), schema.literal("all")).exactOptional(),
    /** The SQL names of the text columns the full-text index reads. */
    fullText: schema.array(schema.string().min(1)).exactOptional(),
    /** The key of the rules the full-text index has, absent for one the database cut. */
    fullTextCacheKey: schema.number().exactOptional(),
    /** The global indexes over the rows, with the SQL names of each row's identifier and scope. */
    globalIndexes: schema
        .array(
            schema.object({
                /** The index's identity. */
                name: schema.string().min(1),
                /** The index's declaration as canonical JSON. */
                declaration: schema.string().min(1),
                /** The SQL name of the column with each row's identifier. */
                id: schema.string().min(1),
                /** The SQL name of the column with each row's scope. */
                scope: schema.string().min(1),
                /** The SQL name of the outbox queueing rows for the home. */
                outbox: schema.string().min(1),
            }),
        )
        .exactOptional(),
    /** The predefined rows as SQL literals by column name, upserted in every database. */
    predefined: schema.array(schema.record(schema.string(), schema.string())).exactOptional(),
    /** The previous SQL names of the table and its columns. */
    moved: schema
        .object({
            /** The table's previous SQL name. */
            table: schema.string().min(1).exactOptional(),
            /** The previous SQL column names by current name. */
            columns: schema.record(schema.string(), schema.string()),
        })
        .exactOptional(),
    /** The renamed columns equal to their previous columns. */
    bridges: schema
        .array(
            schema.object({
                /** The previous column an older release writes. */
                from: schema.string().min(1),
                /** The renamed column the newest release writes. */
                to: schema.string().min(1),
            }),
        )
        .exactOptional(),
    /** The assignments converting each earlier row, by the edition each leads to and the column. */
    conversions: schema
        .record(
            schema.string().regex(/^[1-9]\d*$/u),
            schema.record(schema.string(), Expression.schema),
        )
        .exactOptional(),
});
/** A managed table as declared or applied. */
export type TableState = schema.Infer<typeof TableState>;

/** The version of this engine. */
export const ENGINE = Version.parse(import.meta.destack.package.version);

/** A table's stored state with its engine. */
const TableRecord = TableState.extend({
    /** The engine that last changed the table. */
    engine: Version,
});

/** The tables a database declaration requires in every dialect. */
export const DatabaseState = Object.assign(
    schema.object({
        /** The declared table states per dialect. */
        tables: schema.object({
            /** The SQLite table states. */
            sqlite: schema.array(TableState),
            /** The PostgreSQL table states. */
            postgresql: schema.array(TableState),
        }),
    }),
    {
        /** Describe tables in every dialect. */
        of(tables: readonly Table[], options: DeclareOptions = {}): DatabaseState {
            return {
                tables: {
                    sqlite: declareState(tables, "sqlite", options),
                    postgresql: declareState(tables, "postgresql", options),
                },
            };
        },
    },
);
/** The tables a database declaration requires in every dialect. */
export type DatabaseState = schema.Infer<typeof DatabaseState>;

/** The options of a table declaration. */
export interface DeclareOptions {
    /** Whether the whole database is a replica, without foreign keys. */
    readonly isReplica?: boolean;
    /** The SQL names of replicated tables, which enforce their keys on the home's rows only. */
    readonly replicated?: ReadonlySet<string>;
    /** The packages whose tables to describe, placing the others' tables; all when absent. */
    readonly packages?: readonly PackageId[];
}

/** List the declared tables with an unapplied declaration. */
export function unappliedTables(
    applied: readonly TableState[],
    declared: readonly TableState[],
): string[] {
    const recorded = new Map(applied.map((state) => [state.table.name, state]));

    return declared
        .filter((state) => {
            const current = recorded.get(state.table.name);

            return current === undefined || !coversState(current, state);
        })
        .map((state) => state.table.name);
}

/** Find the applied table a declared one retains or renames. */
export function previousOf(
    declared: TableState,
    applied: readonly AppliedState[],
): AppliedState | undefined {
    return (
        applied.find(({ state }) => state.table.name === declared.table.name) ??
        applied.find(({ state }) => state.table.name === declared.moved?.table)
    );
}

/** Describe a state's log retention and scope column. */
export function logOf(state: TableState): string {
    return canonicalize({
        retention: state.log?.retention,
        appendOnly: state.log?.appendOnly,
        scope: state.log?.scope,
    });
}

/** Report whether an applied state covers a declaration. */
export function coversState(applied: TableState, declared: TableState): boolean {
    // require the same or a newer release and the same log
    if (
        Version.compare(applied.package.version, declared.package.version) < 0 ||
        logOf(applied) !== logOf(declared) ||
        applied.restore !== declared.restore ||
        !JsonValue.equals(applied.multikeyIndexes ?? [], declared.multikeyIndexes ?? []) ||
        !JsonValue.equals(applied.aggregates ?? [], declared.aggregates ?? []) ||
        !JsonValue.equals(applied.dependents ?? [], declared.dependents ?? []) ||
        !JsonValue.equals(applied.sensitive ?? {}, declared.sensitive ?? {}) ||
        !Object.entries(declared.blobs ?? {}).every(([column, blob]) =>
            JsonValue.equals(applied.blobs?.[column] ?? null, blob),
        )
    ) {
        return false;
    }

    // require every declared column
    const columns = new Map(applied.table.columns.map((column) => [column.name, column]));
    const hasColumns = declared.table.columns.every((column) => {
        const current = columns.get(column.name);

        return (
            current !== undefined &&
            (current.nullable || !column.nullable) &&
            JsonValue.equals({ ...current, nullable: column.nullable }, column)
        );
    });

    // require every declared constraint and index
    const entries = new Map(
        [...applied.table.constraints, ...applied.table.indexes].map((entry) => [
            entry.name,
            entry,
        ]),
    );
    const hasConstraints = [...declared.table.constraints, ...declared.table.indexes].every(
        (entry) => {
            const current = entries.get(entry.name);

            return current !== undefined && JsonValue.equals(current, entry);
        },
    );

    // require every declared logged column
    const logged = new Set(applied.log?.columns ?? []);
    const hasLog = (declared.log?.columns ?? []).every((column) => logged.has(column));

    return hasColumns && hasConstraints && hasLog;
}

/** Describe declared tables in one dialect. */
export function declareState(
    tables: readonly Table[],
    dialect: Dialect,
    options: DeclareOptions = {},
): TableState[] {
    // describe each table once per dialect, as both validation and reference indexing read them
    const descriptions = new Map<Table, TableDescription>();
    const describe = (table: Table): TableDescription => {
        // describe a table the first time it is asked for
        const found = descriptions.get(table);
        if (found !== undefined) {
            return found;
        }
        const described = describeTable(table, dialect);
        descriptions.set(table, described);

        return described;
    };

    // refuse a stored table referencing a log-only one
    const logged = new Set(
        tables
            .filter((table) => table[TABLE].storage === "log")
            .map((table) => table[TABLE].sqlName),
    );
    const stored = tables.filter((table) => table[TABLE].storage === "table");
    const [reference] = (logged.size === 0 ? [] : stored).flatMap((table) =>
        describe(table).constraints.flatMap((constraint) =>
            constraint.kind === "foreignKey" && logged.has(constraint.table)
                ? [{ table: table[TABLE].sqlName, references: constraint.table }]
                : [],
        ),
    );
    if (reference !== undefined) {
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `table '${reference.table}' is invalid: references '${reference.references}', which lives only in the log`,
        );
    }

    // add foreign keys to tables this database has and leave other references logical
    const isReplica = options.isReplica === true;
    const declared = expandMultikeyIndexes(stored);
    const local = new Set(isReplica ? [] : declared.map((table) => table[TABLE].sqlName));
    const replicated = options.replicated ?? new Set<string>();
    const { packages } = options;
    const included =
        packages === undefined
            ? declared
            : declared.filter((table) => packages.includes(table[TABLE].package.id));
    const tableSet = new Set(tables);

    // index replicated tables' foreign keys by target table once instead of scanning per target
    const referencesByTarget = new Map<string, DependentDescription[]>();
    if (!isReplica && replicated.size > 0) {
        for (const source of declared) {
            if (!replicated.has(source[TABLE].sqlName)) {
                continue;
            }
            for (const constraint of describe(source).constraints) {
                if (
                    constraint.kind !== "foreignKey" ||
                    !local.has(constraint.table) ||
                    replicated.has(constraint.table)
                ) {
                    continue;
                }
                const list = referencesByTarget.get(constraint.table) ?? [];
                list.push(describeReference(source, constraint));
                referencesByTarget.set(constraint.table, list);
            }
        }
    }

    return included.map((table) => {
        // describe the table with its log
        const definition = table[TABLE];
        const log = describeLog(table);
        const multikeyIndexes = definition.multikeyIndexes.map((each) => each.describe());
        const moved = describeMoves(table);
        const conversions = describeConversions(table);
        const blobs = Object.fromEntries(
            Object.values(definition.columns).flatMap(({ definition: column }) =>
                column.blob === undefined
                    ? []
                    : [[column.name, BlobDescription.parse(column.blob)] as const],
            ),
        );
        const sensitive = Object.fromEntries(
            Object.values(definition.columns).flatMap(({ definition: column }) =>
                column.restore === "all" ? [[column.name, column.restore] as const] : [],
            ),
        );
        const predefined = describePredefined(table, dialect);
        const isReplicated = replicated.has(definition.sqlName);
        const dependents = isReplica
            ? []
            : [
                  ...describeDependents(table, tableSet, isReplicated),
                  ...(referencesByTarget.get(definition.sqlName) ?? []),
              ];

        // keep a replicated table's keys unique among its home rows, leaving references logical
        const described = withinDatabase(describe(table), local, replicated);
        const kept = isReplicated ? asReplicated(described, dialect) : described;

        return {
            package: definition.package,
            table: isReplica ? asReplica(table, kept) : kept,
            properties: describeProperties(table, kept),
            ...(isReplicated ? { isReplicated: true as const } : {}),
            ...(log === undefined ? {} : { log, logTriggerKey: logTriggerKey(dialect) }),
            ...(definition.restore === "all" ? {} : { restore: definition.restore }),
            ...(multikeyIndexes.length === 0 ? {} : { multikeyIndexes }),
            ...(dependents.length === 0 ? {} : { dependents }),
            blobs,
            ...(Object.keys(sensitive).length === 0 ? {} : { sensitive }),
            ...(definition.fullText === undefined
                ? {}
                : {
                      fullText: [...definition.fullText.columns],
                      fullTextCacheKey: FULL_TEXT_CACHE_KEY,
                  }),
            ...(moved === undefined ? {} : { moved }),
            ...(conversions === undefined ? {} : { conversions }),
            ...(predefined.length === 0 ? {} : { predefined }),
            ...(isReplica || isReplicated || definition.globalIndexes.length === 0
                ? {}
                : { globalIndexes: [...definition.globalIndexes] }),
        };
    });
}

/** Describe a declared table state as a database replicating the table stores it. */
export function replicatedState(state: TableState, dialect: Dialect): TableState {
    // keep a replicated state, else mark its replicas and leave its global indexes to its home
    if (state.isReplicated === true) {
        return state;
    }
    const { globalIndexes: _globalIndexes, ...kept } = state;

    return {
        ...kept,
        isReplicated: true,
        table: asReplicated(state.table, dialect),
        properties: { ...state.properties, [REPLICA_COLUMN]: REPLICA_COLUMN },
    };
}

/** Qualify a state's relations with a namespace, preserving the SQL name its log records. */
export function namespaceState(state: TableState, namespace: string | undefined): TableState {
    return namespace === undefined
        ? state
        : renameState(state, (name) => relation(name, namespace));
}

/** Read a namespaced state's relations without their namespace, as its declaration had them. */
export function localState(state: TableState, namespace: string | undefined): TableState {
    // return a separate database's state as it is
    if (namespace === undefined) {
        return state;
    }

    // drop the namespace's prefix from each relation
    return renameState(state, (name) => localName(name, namespace));
}

/** Drop a namespace's prefix from a relation's name, leaving any other name as it is. */
export function localName(name: string, namespace: string | undefined): string {
    const prefix = relation("", namespace);

    return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/** Rename the table, its indexes and every table the state refers to. */
function renameState(state: TableState, name: (relation: string) => string): TableState {
    const { table, aggregates, dependents, multikeyIndexes, moved } = state;

    return {
        ...state,
        table: {
            ...table,
            name: name(table.name),
            constraints: table.constraints.map((constraint) =>
                constraint.kind === "foreignKey"
                    ? { ...constraint, table: name(constraint.table) }
                    : constraint,
            ),
            indexes: table.indexes.map((index) => ({ ...index, name: name(index.name) })),
        },
        ...(aggregates === undefined
            ? {}
            : {
                  aggregates: aggregates.map((aggregate) => ({
                      ...aggregate,
                      table: name(aggregate.table),
                      source: name(aggregate.source),
                  })),
              }),
        ...(dependents === undefined
            ? {}
            : {
                  dependents: dependents.map((dependent) => ({
                      ...dependent,
                      table: name(dependent.table),
                      source: name(dependent.source),
                  })),
              }),
        ...(multikeyIndexes === undefined
            ? {}
            : {
                  multikeyIndexes: multikeyIndexes.map((multikey) => ({
                      ...multikey,
                      table: name(multikey.table),
                      entryTable: name(multikey.entryTable),
                  })),
              }),
        ...(moved?.table === undefined ? {} : { moved: { ...moved, table: name(moved.table) } }),
    };
}

/** Create the stamp table within a database's namespace. */
export function createStamp(namespace?: string): string {
    return `CREATE TABLE IF NOT EXISTS ${quote(relation(STAMP, namespace))} (
        manager TEXT NOT NULL,
        digest TEXT NOT NULL,
        PRIMARY KEY (manager, digest)
    )`;
}

/** Create the state table in a database's namespace, its JSON after what other reads read. */
export function createState(namespace?: string): string {
    return `CREATE TABLE IF NOT EXISTS ${quote(relation(STATE, namespace))} (
        "table" TEXT PRIMARY KEY,
        manager TEXT NOT NULL,
        package_id TEXT NOT NULL,
        is_replicated INTEGER NOT NULL,
        applied_at BIGINT NOT NULL,
        state TEXT NOT NULL,
        blobs TEXT
    )`;
}

/**
 * Add the blob columns to a state table an earlier engine created.
 *
 * They are apart from the state, as earlier engines refuse a state with a field they do not know.
 */
export async function addBlobs(database: DatabaseConnection): Promise<void> {
    // skip a table with them
    const { namespace, schema: inSchema } = database.state;
    const table = relation(STATE, namespace);
    const columns = await database.execute(
        dialectSQL({
            sqlite: sql`SELECT name FROM pragma_table_info(${table})`,
            postgresql: sql`SELECT column_name AS name FROM information_schema.columns
                WHERE table_schema = ${inSchema ?? null} AND table_name = ${table}`,
        }),
        schema.object({ name: schema.string() }),
    );
    if (columns.length === 0 || columns.some(({ name }) => name === "blobs")) {
        return;
    }

    // add them, unknown for every table
    await database.run(sql`ALTER TABLE ${sql.relation(STATE)} ADD COLUMN blobs TEXT`);
}

/** An applied table's local name, its manager, and whether it is a replica. */
export interface AppliedTable {
    /** The table's name in its database's namespace. */
    readonly table: string;
    /** The manager that applied it. */
    readonly manager: string;
    /** Whether the table replicates another database's table. */
    readonly isReplicated: boolean;
}

/** Require a database in a format this code reads. */
export async function requireFormat(
    database: DatabaseConnection,
    tables: readonly string[],
): Promise<void> {
    // accept a database without a log
    const { namespace } = database.state;
    if (!tables.includes(relation(LOG, namespace))) {
        return;
    }

    // read the whole epoch row
    const rows = tables.includes(relation(LOG_EPOCH, namespace))
        ? await database.execute(
              sql`SELECT * FROM ${sql.relation(LOG_EPOCH)} WHERE slot = 1`,
              schema.looseObject({ format: schema.unknown() }),
          )
        : [];
    refuseFormat(rows[0]?.format);
}

/** Refuse a missing format and one out of the range this code reads. */
function refuseFormat(value: unknown): void {
    const format = DATABASE_FORMAT.field().safeParse(value);
    if (!format.success) {
        const detail = format.error.issues.map((issue) => issue.message).join(", ");
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `database is not supported: ${detail}: create the database again`,
        );
    }
}

/** Refuse migrating a database as an owner other than the one its log keeps. */
export function requireScope(scope: string, logged: string): void {
    if (logged !== scope) {
        throw DatabaseError.of(
            "SCOPE_CONFLICT",
            `cannot migrate database of '${logged}': '${scope}' is another owner`,
        );
    }
}

/** Read each applied table's manager and replica flag without its state, given the table names. */
export async function readApplied(
    database: DatabaseConnection,
    tables: readonly string[],
): Promise<AppliedTable[]> {
    // find the state table
    if (!tables.includes(relation(STATE, database.state.namespace))) {
        return [];
    }

    // read each table's narrow row
    const rows = await database.execute(
        sql`SELECT "table", manager, is_replicated FROM ${sql.relation(STATE)}`,
        schema.object({
            table: schema.string(),
            manager: schema.string(),
            is_replicated: schema.number(),
        }),
    );
    const { namespace } = database.state;

    return rows.map((row) => ({
        table: localName(row.table, namespace),
        manager: row.manager,
        isReplicated: row.is_replicated === 1,
    }));
}

/** Read a connected database's table names, within its namespace in a shared SQLite store. */
export async function readTables(database: DatabaseConnection): Promise<string[]> {
    // list the namespace's tables, and outside a namespace the tables of no namespace
    const { namespace } = database.state;
    const prefix = relation("", namespace);
    const owned =
        namespace === undefined
            ? sql`instr(name, '.') = 0`
            : sql`substr(name, 1, ${prefix.length}) = ${prefix}`;
    const rows = await database.execute(
        dialectSQL({
            sqlite: sql`SELECT name FROM sqlite_schema WHERE type = 'table' AND ${owned}`,
            postgresql: sql`SELECT c.relname AS name
                FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
                WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_namespace'::regclass
                    AND d.refobjid = ${database.state.schema ?? null}::regnamespace AND c.relkind IN ('r', 'p')`,
        }),
        schema.object({ name: schema.string() }),
    );

    return rows.map((row) => row.name);
}

/** List the tables among some that have no rows, a column each in statements the engine fits. */
export async function readEmpty(
    database: DatabaseConnection,
    tables: readonly string[],
): Promise<Set<string>> {
    // ask as many tables per statement as the engine returns columns
    const empty = new Set<string>();
    const { columns } = database.driver.session.limits;
    for (let start = 0; start < tables.length; start += columns) {
        // ask each table of the chunk for its first row, a column each, as no compound select is needed
        const chunk = tables.slice(start, start + columns);
        const { schema: inSchema } = database.state;
        const checks = chunk.map(
            (name, index) =>
                `NOT EXISTS (SELECT 1 FROM ${placed(name, { schema: inSchema })}) AS ${quote(`t${index}`)}`,
        );
        const [row] = await database.execute(
            sql.raw(`SELECT ${checks.join(", ")}`),
            schema.record(schema.string(), schema.union([schema.boolean(), schema.number()])),
        );

        // keep the tables answering true, SQLite's 1 or PostgreSQL's true
        for (const [index, name] of chunk.entries()) {
            const answer = present(row, "the emptiness check's row")[`t${index}`];
            if (answer === true || answer === 1) {
                empty.add(name);
            }
        }
    }

    return empty;
}

/** An applied table and the engine that last changed it. */
export interface AppliedState {
    /** The applied state. */
    readonly state: TableState;
    /** The engine that last changed the table. */
    readonly engine: Version;
}

/** The digests of the declarations a manager's tables meet. */
export type Stamp =
    | { readonly kind: "stamped"; readonly digests: readonly string[]; readonly scope: string }
    | { readonly kind: "new" };

/** Read the stamps of the declarations a manager's tables meet, given the database's tables. */
export async function readStamp(
    database: DatabaseConnection,
    manager: string,
    tables: readonly string[],
): Promise<Stamp> {
    // read a database without stamps as new
    const { namespace } = database.state;
    if (!tables.includes(relation(STAMP, namespace))) {
        await requireFormat(database, tables);

        return { kind: "new" };
    }

    // read the manager's stamps, each with the whole epoch row, which an older format shapes differently
    const rows = await database.execute(
        sql`SELECT epoch.*, stamp.digest AS stamp FROM ${sql.relation(LOG_EPOCH)} AS epoch
            LEFT JOIN ${sql.relation(STAMP)} AS stamp ON stamp.manager = ${manager}
            WHERE epoch.slot = 1`,
        schema.looseObject({
            stamp: schema.string().nullable(),
            scope: schema.string().nullable(),
            format: schema.unknown(),
        }),
    );

    // refuse a format this code does not read, then answer the stamps in the log's scope
    const epoch = present(rows[0], "the log's epoch");
    refuseFormat(epoch.format);
    const digests = rows.flatMap(({ stamp }) => (stamp === null ? [] : [stamp]));

    return digests.length === 0
        ? { kind: "new" }
        : { kind: "stamped", digests, scope: present(epoch.scope, "the log's scope") };
}

/** Record the stamp of a declaration a manager's tables meet. */
export async function writeStamp(
    database: DatabaseConnection,
    manager: string,
    digest: string,
): Promise<void> {
    await database.run(
        sql`INSERT INTO ${sql.relation(STAMP)} (manager, digest) VALUES (${manager}, ${digest})
            ON CONFLICT (manager, digest) DO NOTHING`,
    );
}

/** Delete a manager's stamps, before its tables stop meeting their declarations. */
export async function deleteStamps(database: DatabaseConnection, manager: string): Promise<void> {
    await database.run(sql`DELETE FROM ${sql.relation(STAMP)} WHERE manager = ${manager}`);
}

/** Read every managed table's applied state, with its manager. */
export async function readState(database: DatabaseConnection): Promise<AppliedState[]> {
    // decode each stored state in name order, refusing the first one in an unknown format
    const states: AppliedState[] = [];
    for (const stored of await readStored(database, await readTables(database))) {
        states.push(await decodeState(database, stored));
    }

    return states;
}

/** When a managed table's state last applied. */
export interface AppliedTime {
    /** The table's name within the database's namespace. */
    readonly table: string;
    /** The manager that applied it. */
    readonly manager: string;
    /** When its state applied last. */
    readonly appliedAt: number;
}

/** A managed table's encoded applied state. */
export interface StoredState extends AppliedTime {
    /** The applied state as JSON. */
    readonly state: string;
    /** What its blob columns do as JSON, null where an earlier engine applied the table. */
    readonly blobs: string | null;
}

/** Read the managed tables' stored states in name order, given all table names. */
export async function readStored(
    database: DatabaseConnection,
    tables: readonly string[],
): Promise<StoredState[]> {
    // find the state table
    if (!tables.includes(relation(STATE, database.state.namespace))) {
        return [];
    }

    // read each table's row, without blob columns where an earlier engine created the table
    const rows = await database.execute(
        sql`SELECT * FROM ${sql.relation(STATE)} ORDER BY "table"`,
        schema.looseObject({
            table: schema.string(),
            state: schema.string(),
            blobs: schema.string().nullish(),
            manager: schema.string(),
            applied_at: appliedTime,
        }),
    );

    return rows.map(({ table, state, manager, blobs, applied_at: time }) => ({
        table,
        state,
        manager,
        blobs: blobs ?? null,
        appliedAt: time,
    }));
}

/** Read the applied states of the tables with blob columns, refusing a table without a record. */
export async function readBlobStates(database: DatabaseConnection): Promise<TableState[]> {
    // refuse a table an earlier engine applied, as its blobs would read as unreferenced
    const stored = await readStored(database, await readTables(database));
    const unrecorded = stored.find((each) => each.blobs === null);
    if (unrecorded !== undefined) {
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `cannot read the referenced blobs: the blob columns of table '${unrecorded.table}' are not recorded`,
        );
    }

    // decode the states of the tables with some
    const applied = await Promise.all(
        stored.filter((each) => each.blobs !== "{}").map((each) => decodeState(database, each)),
    );

    return applied.map(({ state }) => localState(state, database.state.namespace));
}

/** Read every managed table's applied time. */
export async function readTimes(database: DatabaseConnection): Promise<AppliedTime[]> {
    const rows = await database.execute(
        sql`SELECT "table", manager, applied_at FROM ${sql.relation(STATE)}`,
        schema.object({
            table: schema.string(),
            manager: schema.string(),
            applied_at: appliedTime,
        }),
    );

    return rows.map(({ applied_at: time, ...row }) => ({ ...row, appliedAt: time }));
}

/** Decode a stored state, refusing one in a format this release no longer reads. */
export async function decodeState(
    database: DatabaseConnection,
    stored: StoredState,
    declared?: TableState,
): Promise<AppliedState> {
    // read the state with its blob columns
    // TODO #Cleanup: stop dropping blobs once no development database has them in a state
    const { blobs: _blobs, ...recorded } = JsonValue.object(JSON.parse(stored.state));
    const record =
        stored.blobs === null
            ? recorded
            : { ...recorded, blobs: JsonValue.object(JSON.parse(stored.blobs)) };

    // take the declared state where the stored one equals it
    if (declared !== undefined) {
        const last = TableRecord.pick({ engine: true }).safeParse(record);
        if (last.success && JsonValue.equals(record, { ...declared, ...last.data })) {
            return { state: declared, engine: last.data.engine };
        }
    }

    // parse the state, reading the database's name only for a refusal
    const parsed = TableRecord.safeParse(record);
    if (!parsed.success) {
        const name = await readName(database);
        const detail = schema.prettifyError(parsed.error);
        throw DatabaseError.of(
            "MIGRATION_BROKEN",
            `the applied state of table '${stored.table}' in database '${name}' has an unknown format: ${detail}`,
            { cause: parsed.error },
        );
    }

    // split the engine from the declared state
    const { engine, ...state } = parsed.data;

    return { state, engine };
}

/** Read the database's name: the server's database and schema, or a SQLite store's namespace. */
export async function readName(database: DatabaseConnection): Promise<string> {
    // read a SQLite database's file, in memory without one, and its namespace in a shared store
    const { namespace } = database.state;
    if (database.dialect === "sqlite") {
        const [main] = await database.execute(
            sql`SELECT file FROM pragma_database_list WHERE name = 'main'`,
            schema.object({ file: schema.string() }),
        );
        const file = main === undefined || main.file === "" ? "in memory" : main.file;

        return namespace === undefined ? `sqlite ${file}` : `sqlite ${file} namespace ${namespace}`;
    }

    // read the server's database and schema
    const [row] = await database.execute(
        sql`SELECT current_database() || '.' || ${present(database.state.schema, "the database's schema")} AS name`,
        schema.object({ name: schema.string() }),
    );

    return present(row, "the current database").name;
}

/** Record the applied state of one table, its applied time past the previous one on every apply. */
export function writeState(
    { state: { blobs, ...state }, engine }: AppliedState,
    manager: string,
    appliedAt: number,
    namespace?: string,
): string {
    // store the replica flag and the blob columns apart from the state
    const encoded = literal(JSON.stringify({ ...state, engine }));
    const recorded = blobs === undefined ? "NULL" : literal(JSON.stringify(blobs));
    const table = quote(relation(STATE, namespace));
    const replicated = state.isReplicated === true ? 1 : 0;

    return `INSERT INTO ${table} ("table", manager, package_id, is_replicated, applied_at, state, blobs)
        VALUES (${literal(state.table.name)}, ${literal(manager)}, ${literal(state.package.id)}, ${replicated}, ${appliedAt}, ${encoded}, ${recorded})
        ON CONFLICT ("table") DO UPDATE SET manager = excluded.manager,
            package_id = excluded.package_id,
            is_replicated = excluded.is_replicated,
            applied_at = CASE WHEN excluded.applied_at > ${table}.applied_at
                THEN excluded.applied_at ELSE ${table}.applied_at + 1 END,
            state = excluded.state,
            blobs = excluded.blobs`;
}

/** Forget the applied state of a dropped table within a database's namespace. */
export function deleteState(table: string, namespace?: string): string {
    return `DELETE FROM ${quote(relation(STATE, namespace))} WHERE "table" = ${literal(table)}`;
}

/** List a column's previous names, the latest first, up to a name used before. */
export function previousNames({ moved }: Pick<TableState, "moved">, column: string): string[] {
    // follow the renames back
    const names: string[] = [];
    let previous = moved?.columns[column];
    while (previous !== undefined && previous !== column && !names.includes(previous)) {
        names.push(previous);
        previous = moved?.columns[previous];
    }

    return names;
}

/** Map every previous name of a table's columns to the present one. */
export function presentNames(state: TableState): ReadonlyMap<string, string> {
    return new Map(
        state.table.columns.flatMap(({ name }) =>
            previousNames(state, name).map((previous) => [previous, name] as const),
        ),
    );
}

/** Describe a table's previous names in SQL terms. */
function describeMoves(table: Table): TableState["moved"] {
    // map each moved column to its previous name
    const definition = table[TABLE];
    const columns = Object.fromEntries(
        Object.entries(definition.moved.columns ?? {}).flatMap(([property, previous]) =>
            previous === undefined ? [] : [[definition.columnName(property), previous]],
        ),
    );
    if (definition.moved.table === undefined && Object.keys(columns).length === 0) {
        return undefined;
    }

    return {
        ...(definition.moved.table === undefined
            ? {}
            : { table: qualify(definition.package, definition.moved.table) }),
        columns,
    };
}

/** Render each predefined row as SQL literals of its stored columns, by column name. */
function describePredefined(table: Table, dialect: Dialect): Record<string, string>[] {
    const definition = table[TABLE];

    return definition.predefined.map((row) =>
        Object.fromEntries(
            Object.entries(definition.columns)
                .filter(([, column]) => column.definition.generated === undefined)
                .map(([property, column]) => {
                    // require every stored column's value
                    const value = row[property];
                    if (value === undefined) {
                        throw new TypeError(
                            `predefined row of '${definition.name}' has no '${property}' value`,
                        );
                    }

                    return [column.definition.name, inline(sql.param(value, column), dialect)];
                }),
        ),
    );
}

/** Describe each edition's conversion over the stored row, its declared columns by SQL name. */
function describeConversions(table: Table): TableState["conversions"] {
    // read each assignment's columns by SQL name, a name the table lacks as a stored column's
    const definition = table[TABLE];
    const releases = Object.entries(definition.convert);
    if (releases.length === 0) {
        return undefined;
    }
    const columnOf = (property: string) => definition.columnName(property);

    return Object.fromEntries(
        releases.map(([release, conversion]) => [
            release,
            Object.fromEntries(
                Object.entries(conversion).flatMap(([property, expression]) =>
                    expression === undefined
                        ? []
                        : [[columnOf(property), Expression.rename(expression, columnOf)]],
                ),
            ),
        ]),
    );
}

/** Describe the rows referencing a table's rows that this database cascades. */
function describeDependents(
    table: Table,
    tables: ReadonlySet<Table>,
    isReplicated: boolean,
): DependentDescription[] {
    // take a replicated table's dependents this database has, its declarer cascading the others
    const definition = table[TABLE];
    const kept = Table.dependents(table, tables).filter(
        (dependent) => !isReplicated || tables.has(dependent.from()),
    );

    return kept.map((dependent) => {
        // require the dependent table and a single-column key
        const source = dependent.from();
        if (!tables.has(source)) {
            throw new TypeError(
                `dependents of '${definition.name}' reference undeclared table '${source[TABLE].name}'`,
            );
        }
        const [id, ...rest] = loggedKey(table);
        if (id === undefined || rest.length > 0) {
            throw new TypeError(`dependents of '${definition.name}' need a single-column key`);
        }

        return {
            table: definition.sqlName,
            source: source[TABLE].sqlName,
            keys: [
                {
                    column: source[TABLE].column(dependent.key).definition.name,
                    references: id.definition.name,
                },
            ],
            where: Object.entries(dependent.where ?? {}).map(([name, value]) => ({
                column: source[TABLE].column(name).definition.name,
                value,
            })),
            onDelete: dependent.onDelete,
        };
    });
}

/** Let a replica leave out the columns its log never records: sensitive ones. */
function asReplica(table: Table, described: TableDescription): TableDescription {
    const logged = new Set(
        Object.values(table[TABLE].logged).map((column) => column.definition.name),
    );

    // leave the declared checks to the home, whose rows a replica takes with guarded fields masked
    return {
        ...described,
        columns: described.columns.map((column) =>
            logged.has(column.name) ? column : { ...column, nullable: true },
        ),
        constraints: described.constraints.filter((constraint) => constraint.kind !== "check"),
    };
}

/** Read each described column's property in code, its SQL name for a column the database adds. */
function describeProperties(table: Table, described: TableDescription): Record<string, string> {
    const declared = new Map(
        table[TABLE].entries.map(([property, column]) => [column.definition.name, property]),
    );

    return Object.fromEntries(
        described.columns.map((column) => [column.name, declared.get(column.name) ?? column.name]),
    );
}

/** Select a table's foreign keys to the database's tables, leaving replica references logical. */
function withinDatabase(
    table: TableDescription,
    local: ReadonlySet<string>,
    replicated: ReadonlySet<string>,
): TableDescription {
    return {
        ...table,
        constraints: table.constraints.filter(
            (constraint) =>
                constraint.kind !== "foreignKey" ||
                (local.has(constraint.table) && !replicated.has(constraint.table)),
        ),
    };
}

/** Describe a replicated table: replicas marked, keys unique among the rest, no foreign keys. */
function asReplicated(described: TableDescription, dialect: Dialect): TableDescription {
    // cover the rows the home wrote
    const home = `${quote(REPLICA_COLUMN)} = 0`;

    // require values in the home's rows alone, except in the primary key and the scope, which the log keys rows by
    const keyed = new Set([
        "scope",
        ...described.constraints.flatMap((constraint) =>
            constraint.kind === "primaryKey" ? constraint.columns : [],
        ),
    ]);
    const required = described.columns.filter(
        (column) => !column.nullable && !keyed.has(column.name),
    );
    const checks = required.map((column) => ({
        kind: "check" as const,
        name: boundedName(`${described.name}_${column.name}_home`),
        expression: `${quote(column.name)} IS NOT NULL OR ${quote(REPLICA_COLUMN)} = 1`,
    }));

    return {
        ...described,
        columns: [
            ...described.columns.map((column) =>
                keyed.has(column.name) ? column : { ...column, nullable: true },
            ),
            describeColumn(integer(REPLICA_COLUMN).notNull().default(0), dialect),
        ],
        constraints: [
            ...described.constraints
                .filter(
                    (constraint) =>
                        constraint.kind !== "unique" && constraint.kind !== "foreignKey",
                )
                .map((constraint) =>
                    constraint.kind === "check"
                        ? {
                              ...constraint,
                              expression: `(${constraint.expression}) OR ${quote(REPLICA_COLUMN)} = 1`,
                          }
                        : constraint,
                ),
            ...checks,
        ],
        indexes: [...described.indexes, ...uniqueIndexes(described)].map((index) =>
            !index.unique
                ? index
                : {
                      ...index,
                      where: index.where === undefined ? home : `(${index.where}) AND ${home}`,
                  },
        ),
    };
}

/** Describe a replicated table's home rows referencing a local table as its dependent. */
function describeReference(source: Table, constraint: ForeignKeyDescription): DependentDescription {
    return {
        table: constraint.table,
        source: source[TABLE].sqlName,
        keys: constraint.columns.map((column, index) => ({
            column,
            references: present(
                constraint.references[index],
                "the foreign key's referenced column",
            ),
        })),
        where: [{ column: REPLICA_COLUMN, value: 0 }],
        onDelete: deletion(constraint),
    };
}

/** Read how deleting a referenced row treats a foreign key's rows: cascade or refuse. */
function deletion(constraint: ForeignKeyDescription): DependentDescription["onDelete"] {
    const { onDelete = "no action" } = constraint;

    // cascade
    if (onDelete === "cascade") {
        return "cascade";
    }
    // refuse for no action
    else if (onDelete === "no action") {
        return "restrict";
    }
    // reject an action that writes the referencing rows, which a trigger here does not
    else {
        throw new TypeError(
            `foreign key '${constraint.name}' is invalid: a replicated table deletes by cascade or no action, not '${onDelete}'`,
        );
    }
}

/** Describe a table's unique constraints as unique indexes over the same columns. */
function uniqueIndexes(described: TableDescription): IndexDescription[] {
    return described.constraints.flatMap((constraint) =>
        constraint.kind === "unique"
            ? [
                  {
                      name: constraint.name,
                      unique: true,
                      columns: constraint.columns.map((column) => ({ column })),
                  },
              ]
            : [],
    );
}
