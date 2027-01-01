import {
    and,
    asc,
    eq,
    isNotNull,
    isNull,
    inArray,
    Key,
    or,
    sql,
    TABLE,
    type Dialect,
    type SQL,
    type SQLWrapper,
    Statement,
    listed,
    DatabaseError,
    type Row,
    type Select,
    type SelectRecord,
    Scalar,
    Table,
    Change,
    type Condition,
    LogPosition,
    type Watermark,
} from "@destack/db";
import { type DatabaseConnection, ReadSet, Snapshot } from "@destack/db/database";
import { SyncError } from "../error/error.ts";
import { Failure } from "@destack/error";
import { canonicalize, schema, found, JsonValue } from "@destack/schema";
import { PublicationAudience, type SubscriptionRecord } from "./publication.ts";
import { Subject } from "../call/subject.ts";
import { type Audience, Watch } from "../feed/audience.ts";
import type { ReplicaTables } from "../query/page.ts";
import { scopeTable } from "../scope/table.ts";
import { abortable, abortTrace, Deadline } from "@destack/environment";
import {
    replica,
    replicaScope,
    type Reflection,
    replicaPosition,
    replicaSubscription,
    replicaResult,
    replicaKey,
    replicaOrphan,
    type ReplicaDirection,
} from "./table.ts";

/** The table and key of an orphan, among the other columns. */
const ORPHAN_KEY = schema.looseObject({ table: schema.string(), key: schema.string() });

/** The keys of one read, below the 32,766 parameters of an SQLite statement. */
const KEY_BATCH = 1000;

/** The scopes each of a replica's tables' rows live in, by the table's SQL name. */
type ReplicaLiving = Record<string, string[]>;

/** A replica's position row without its key. */
export type ReplicaPosition = Omit<Select<typeof replicaPosition>, "name" | "scope">;

/** A replica's mark: the position of its last page, or the failure that ended its follow. */
const ReplicaMark = schema.union([
    schema.object({
        /** The home position the replica applied. */
        position: LogPosition,
        /** When the page arrived, in UTC epoch milliseconds. */
        at: schema.number(),
    }),
    schema.object({
        /** The failure that ended the replica's follow. */
        failure: Failure,
        /** When the follow failed, in UTC epoch milliseconds. */
        at: schema.number(),
    }),
]);
/** A replica's mark: the position of its last page, or the failure that ended its follow. */
type ReplicaMark = schema.Infer<typeof ReplicaMark>;

/** The layout digest of each replicated table, by SQL name. */
export type Layouts = Readonly<Record<string, string>>;

/** A replica's registration, which its pages leave as it is: its row, scopes and subscription. */
export type ReplicaRegistration = Select<typeof replica> & {
    /** The scopes each replicated table's rows live in, by SQL name. */
    readonly living: ReplicaLiving;
    /** The subscription it follows, absent for a replica without one. */
    readonly subscription: SubscriptionRecord | undefined;
    /** The audience its subscription is decided for, absent without a subscription. */
    readonly audience: PublicationAudience | undefined;
};

/** A replica's registration with its position. */
export type ReplicaRecord = ReplicaRegistration &
    Omit<Select<typeof replicaPosition>, "name" | "scope">;

/** Join a replica's registration to its subscription, by the replica's name and scope. */
const SUBSCRIBED = and(
    eq(replicaSubscription.name, replica.name),
    eq(replicaSubscription.scope, replica.scope),
);

/** Join a replica's registration to its position, by the replica's name and scope. */
export const POSITIONED = and(
    eq(replicaPosition.name, replica.name),
    eq(replicaPosition.scope, replica.scope),
);

/** A calling principal's fields as values or bound operands. */
interface SubjectOperands {
    /** The principal's package. */
    readonly packageId: Subject["packageId"] | SQLWrapper;
    /** The principal's type. */
    readonly type: string | SQLWrapper;
    /** The principal's scope. */
    readonly scope: string | SQLWrapper;
    /** The principal's identifier. */
    readonly id: string | SQLWrapper;
}

/** A replica with the position of its home's log it has applied. */
export interface ReplicaHome {
    /** The replica's name. */
    readonly name: string;
    /** The scope the replica replicates. */
    readonly scope: string;
    /** The position of its home's log, absent before the replica recorded one. */
    readonly home: LogPosition | undefined;
}

/** The columns a replica's table listing reads. */
const STORED = {
    name: replicaScope.name,
    scope: replicaScope.scope,
    table: replicaScope.table,
    living: replicaScope.living,
};

/** Build the listing of replicas' tables: every replica's, or those a reader or principal sees. */
function tablesRead(seen: "every" | "readers" | "callers") {
    return new Statement((value, database) => {
        // read every replica's tables in a stable order
        const query = database.select(STORED).from(replicaScope);
        if (seen === "every") {
            return query.orderBy(...Object.values(STORED));
        }

        // read those the reader or the principal sees by their subscriptions
        return query
            .innerJoin(
                replicaSubscription,
                and(
                    eq(replicaSubscription.name, replicaScope.name),
                    eq(replicaSubscription.scope, replicaScope.scope),
                ),
            )
            .where(ReplicaSet.seen(value, seen === "callers"))
            .orderBy(...Object.values(STORED));
    });
}

/** The listings of replicas' tables. */
const REPLICA_TABLES = {
    every: tablesRead("every"),
    readers: tablesRead("readers"),
    callers: tablesRead("callers"),
};

/** Read a replica's stored record. */
export const ReplicaRecord = {
    /** Decide whether a record has a position, its home position included. */
    isAt(record: ReplicaRecord | undefined, position: ReplicaPosition): boolean {
        return (
            record !== undefined &&
            record.log === position.log &&
            record.epoch === position.epoch &&
            record.sequence === position.sequence &&
            record.originLog === position.originLog &&
            record.originEpoch === position.originEpoch &&
            record.originSequence === position.originSequence
        );
    },

    /** Read a record's home position, absent before its first snapshot. */
    origin(record: Select<typeof replicaPosition>): LogPosition | undefined {
        const { position, origin } = ReplicaRecord.positions(record);

        return origin ?? position;
    },

    /** Read a record's source position and its relaying source's home position, when recorded. */
    positions(record: Select<typeof replicaPosition>): {
        readonly position?: LogPosition;
        readonly origin?: LogPosition;
    } {
        const { log, epoch, sequence, originLog, originEpoch, originSequence } = record;

        return {
            ...(log === null || epoch === null || sequence === null
                ? {}
                : { position: { log, epoch, sequence } }),
            ...(originLog === null || originEpoch === null || originSequence === null
                ? {}
                : { origin: { log: originLog, epoch: originEpoch, sequence: originSequence } }),
        };
    },
};

/** The SQL names of the tables with a replica's registration. */
const REGISTRATION_TABLES = [
    replica[TABLE].sqlName,
    replicaSubscription[TABLE].sqlName,
    replicaScope[TABLE].sqlName,
];

/** The SQL names of the replica metadata tables read by find. */
const FIND_TABLES = [...REGISTRATION_TABLES, replicaPosition[TABLE].sqlName];

/** The SQL names of the replica metadata tables read by including. */
const INCLUDING_TABLES = [...REGISTRATION_TABLES, replicaKey[TABLE].sqlName];

/** The SQL name of the replica scope table read by isReplicated. */
const SCOPE_TABLES = [replicaScope[TABLE].sqlName];

/** The SQL names of the replica metadata tables read by tables. */
const TABLE_LIST_TABLES = [replicaScope[TABLE].sqlName, replicaSubscription[TABLE].sqlName];

/** The SQL names of the replica metadata tables read by reflections and recorded. */
const REFLECTION_TABLES = [replica[TABLE].sqlName, replicaPosition[TABLE].sqlName];

/** The SQL name of the replica result table read by results. */
const RESULT_TABLES = [replicaResult[TABLE].sqlName];

/** The values of a replica aggregate group's keys. */
const GroupValues = schema.record(schema.string(), Scalar);

/** One stored aggregate group row of a replica, with its group keys parsed once. */
export interface ReplicaResultRow {
    /** The canonical JSON key of the group. */
    readonly key: string;
    /** The parsed group values. */
    readonly group: Readonly<Record<string, Scalar>>;
    /** The group's measures by name. */
    readonly values: Readonly<Record<string, Scalar>>;
    /** The rows of the group. */
    readonly rows: number;
    /** Each average's sum and count of present values, by measure name. */
    readonly averages: Readonly<
        Record<string, { readonly sum: Scalar; readonly count: number }>
    > | null;
}

/** One replica's identity, replicated tables and source logs, as acyclicity checks read it. */
export interface RecordedReplica {
    /** The replica's name. */
    readonly name: string;
    /** The replica's scope. */
    readonly scope: string;
    /** The source log, absent before the first snapshot. */
    readonly log: string | null;
    /** The home log, absent when the source is the home. */
    readonly originLog: string | null;
    /** The replicated tables' SQL names. */
    readonly tables: readonly string[];
}

/** A versioned map of cached values valid at unchanged table commit versions. */
interface VersionedMap<Value> {
    /** The commit versions of the tables when the map was populated. */
    readonly versions: readonly number[];
    /** The values read by key. */
    readonly entries: Map<string, { readonly value: Value }>;
}

/** A database's cached replica metadata, valid at unchanged table commit versions. */
class ReplicaCache {
    /** Cached `find` records by `name\0scope`. */
    #found: VersionedMap<ReplicaRecord | undefined> | undefined;
    /** Cached `registration` records by `name\0scope`. */
    #registered: VersionedMap<ReplicaRegistration | undefined> | undefined;
    /** Cached `including` results by joined scopes. */
    #included: VersionedMap<readonly ReplicaRegistration[]> | undefined;
    /** Cached `tables` listings by reader key. */
    #tables: VersionedMap<readonly ReplicaTables[]> | undefined;
    /** Cached `reflections` listings. */
    #reflections: VersionedMap<readonly Reflection[]> | undefined;
    /** Cached `recorded` listings for acyclicity checks. */
    #recorded: VersionedMap<readonly RecordedReplica[]> | undefined;
    /** Cached `results` maps by `name\0scope`, each mapping query name to its parsed group rows. */
    #results: VersionedMap<ReadonlyMap<string, readonly ReplicaResultRow[]>> | undefined;
    /** Cached living scopes and `(scope, table)` pairs from `replicaScope`. */
    #scopes:
        | {
              readonly versions: readonly number[];
              readonly living: ReadonlySet<string>;
              readonly tables: ReadonlySet<string>;
          }
        | undefined;

    /** Read or populate a `find` entry when the watch versions all metadata tables. */
    find(
        database: DatabaseConnection,
        name: string,
        scope: string,
        read: () => Promise<ReplicaRecord | undefined>,
    ): Promise<ReplicaRecord | undefined> {
        return this.#read(
            database,
            FIND_TABLES,
            () => this.#found,
            (next) => {
                this.#found = next;
            },
            `${name}\0${scope}`,
            read,
        );
    }

    /** Read or populate a `registration` entry when the watch versions its tables. */
    registration(
        database: DatabaseConnection,
        name: string,
        scope: string,
        read: () => Promise<ReplicaRegistration | undefined>,
    ): Promise<ReplicaRegistration | undefined> {
        return this.#read(
            database,
            REGISTRATION_TABLES,
            () => this.#registered,
            (next) => {
                this.#registered = next;
            },
            `${name}\0${scope}`,
            read,
        );
    }

    /** Read or populate an `including` entry when the watch versions all metadata tables. */
    async including(
        database: DatabaseConnection,
        scopes: readonly string[],
        read: () => Promise<ReplicaRegistration[]>,
    ): Promise<ReplicaRegistration[]> {
        return [
            ...(await this.#read(
                database,
                INCLUDING_TABLES,
                () => this.#included,
                (next) => {
                    this.#included = next;
                },
                scopes.join("\0"),
                read,
            )),
        ];
    }

    /** Read or populate a `tables` listing when the watch versions its tables. */
    tables(
        database: DatabaseConnection,
        key: string,
        read: () => Promise<readonly ReplicaTables[]>,
    ): Promise<readonly ReplicaTables[]> {
        return this.#read(
            database,
            TABLE_LIST_TABLES,
            () => this.#tables,
            (next) => {
                this.#tables = next;
            },
            key,
            read,
        );
    }

    /** Read or populate a `reflections` listing when the watch versions its tables. */
    async reflections(
        database: DatabaseConnection,
        read: () => Promise<readonly Reflection[]>,
    ): Promise<Reflection[]> {
        return [
            ...(await this.#read(
                database,
                REFLECTION_TABLES,
                () => this.#reflections,
                (next) => {
                    this.#reflections = next;
                },
                "",
                read,
            )),
        ];
    }

    /** Read or populate a `recorded` listing when the watch versions its tables. */
    recorded(
        database: DatabaseConnection,
        read: () => Promise<readonly RecordedReplica[]>,
    ): Promise<readonly RecordedReplica[]> {
        return this.#read(
            database,
            REFLECTION_TABLES,
            () => this.#recorded,
            (next) => {
                this.#recorded = next;
            },
            "",
            read,
        );
    }

    /** Read or populate `replicaResult` rows for one `(name, scope)`, grouped by query. */
    results(
        database: DatabaseConnection,
        name: string,
        scope: string,
        read: () => Promise<ReadonlyMap<string, readonly ReplicaResultRow[]>>,
    ): Promise<ReadonlyMap<string, readonly ReplicaResultRow[]>> {
        return this.#read(
            database,
            RESULT_TABLES,
            () => this.#results,
            (next) => {
                this.#results = next;
            },
            `${name}\0${scope}`,
            read,
        );
    }

    /** Read or populate a keyed entry in a versioned cache map. */
    async #read<Value>(
        database: DatabaseConnection,
        tables: readonly string[],
        get: () => VersionedMap<Value> | undefined,
        set: (next: VersionedMap<Value>) => void,
        key: string,
        read: () => Promise<Value>,
    ): Promise<Value> {
        // read directly inside a transaction or before the commit watch is complete
        const versions = ReplicaCache.#versions(database, tables);
        if (versions === undefined) {
            return read();
        }

        // start again at other versions
        const known = get();
        const isCurrent = known !== undefined && ReplicaCache.#same(known.versions, versions);
        const { entries } = isCurrent
            ? known
            : { entries: new Map<string, { readonly value: Value }>() };
        if (!isCurrent) {
            set({ versions, entries });
        }

        // take a value read at the same versions
        const cached = entries.get(key);
        if (cached !== undefined) {
            return cached.value;
        }

        // cache the value only once the read ends
        const value = await read();
        const after = ReplicaCache.#versions(database, tables);
        if (after !== undefined && ReplicaCache.#same(versions, after)) {
            entries.set(key, { value });
        }

        return value;
    }

    /** Report whether a scope or `(scope, table)` is replicated, absent when uncacheable. */
    async isReplicated(
        snapshot: Snapshot,
        scope: string,
        tableName: string | undefined,
    ): Promise<boolean | undefined> {
        // fall back for positioned snapshots, active SQL transactions or incomplete watches
        const { database } = snapshot;
        if (snapshot.position !== undefined) {
            return undefined;
        }
        const versions = ReplicaCache.#versions(database, SCOPE_TABLES);
        if (versions === undefined) {
            return undefined;
        }

        // fall back when this snapshot wrote replicaScope, else record the exists read
        const where = { living: scope, ...(tableName === undefined ? {} : { table: tableName }) };
        const read = new ReadSet();
        read.exists(replicaScope, where);
        if ((await snapshot.touched(read)) !== undefined) {
            return undefined;
        }

        // reuse the cached living scopes at the same version, else read all replicaScope rows once
        if (this.#scopes === undefined || !ReplicaCache.#same(this.#scopes.versions, versions)) {
            const rows = await database
                .select({ living: replicaScope.living, table: replicaScope.table })
                .from(replicaScope);
            const after = ReplicaCache.#versions(database, SCOPE_TABLES);
            const living = new Set(rows.map((row) => row.living));
            const tables = new Set(rows.map((row) => `${row.living}\0${row.table}`));
            if (after !== undefined && ReplicaCache.#same(versions, after)) {
                this.#scopes = { versions, living, tables };
            }
            snapshot.reads?.add(read);

            return tableName === undefined
                ? living.has(scope)
                : tables.has(`${scope}\0${tableName}`);
        }

        // record the read and answer from the cached index
        snapshot.reads?.add(read);

        return tableName === undefined
            ? this.#scopes.living.has(scope)
            : this.#scopes.tables.has(`${scope}\0${tableName}`);
    }

    /** Read commit versions for tables while safe to cache. */
    static #versions(
        database: DatabaseConnection,
        tables: readonly string[],
    ): readonly number[] | undefined {
        return database.cacheVersions(tables);
    }

    /** Report whether two commit version lists match element by element. */
    static #same(left: readonly number[], right: readonly number[]): boolean {
        return (
            left.length === right.length && left.every((version, index) => version === right[index])
        );
    }
}

/** The replicas a database stores: their records, positions, marks and subscriptions. */
export class ReplicaSet {
    /** Cached replica metadata by database state. */
    static readonly #caches = new WeakMap<DatabaseConnection["state"], ReplicaCache>();
    /** The database the replicas live in. */
    readonly database: DatabaseConnection;

    /** Read the cache of a database connection, made on first use. */
    static #cache(database: DatabaseConnection): ReplicaCache {
        const known = ReplicaSet.#caches.get(database.state) ?? new ReplicaCache();
        ReplicaSet.#caches.set(database.state, known);

        return known;
    }

    /** Read the replicas of a database. */
    constructor(database: DatabaseConnection) {
        this.database = database;
    }

    /** Hide the orphans from an audience. */
    hideOrphans(audience: Audience): Audience {
        const orphans = Watch.of(replicaOrphan, "every");

        return {
            ...audience,
            get key() {
                return `${audience.key}:current`;
            },
            watches: (tables) => [...audience.watches(tables), orphans],
            candidates: async (table, extent, permission, scopes) => {
                // hide the orphans
                const candidates = await audience.candidates(table, extent, permission, scopes);
                if (extent === "all") {
                    return candidates;
                }
                const current = ReplicaSet.#isCurrent(table);

                return candidates === "all" ? current : sql`(${candidates} AND ${current})`;
            },
            readable: async (table, permission, where) => {
                const readable = await audience.readable(table, permission, where);

                return sql`(${readable} AND ${ReplicaSet.#isCurrent(table)})`;
            },
            visible: async (table, rows, position, permission) => {
                const [visible, keys] = await Promise.all([
                    audience.visible(table, rows, position, permission),
                    this.orphans(
                        table,
                        rows.map((row) => Key.name(table, row)),
                    ),
                ]);

                return new Set(
                    [...visible].filter((index) => {
                        const row = rows[index];

                        return row !== undefined && !keys.has(Key.name(table, row));
                    }),
                );
            },
            invalidates: async (changes) => {
                // decide the changed rows again
                const invalidation = await audience.invalidates(changes);
                const conditions = this.#orphanChanges(
                    changes.filter((change) => Watch.matches([orphans], change)),
                );
                if (conditions.size === 0) {
                    return invalidation;
                }

                return {
                    ...invalidation,
                    rows: async (snapshots) => {
                        const rows = new Map(await invalidation.rows?.(snapshots));
                        for (const [table, condition] of conditions) {
                            const other = rows.get(table);
                            rows.set(
                                table,
                                other === undefined ? condition : { OR: [other, condition] },
                            );
                        }

                        return rows;
                    },
                };
            },
        };
    }

    /** Delete the orphans among some keys of a table, and leave every row a replica includes. */
    async deleteOrphans(table: Table, keys: readonly string[]): Promise<void> {
        const orphans = await this.orphans(table, keys);
        if (orphans.size > 0) {
            await this.#write(async (transaction) => {
                await ReplicaSet.#deleteRows(transaction, table, [...orphans]);
            });
        }
    }

    /** Delete the earliest orphans, and report whether there was one. */
    async evictOrphans(): Promise<boolean> {
        // find the earliest time
        const [earliest] = await this.database
            .select({ at: replicaOrphan.at })
            .from(replicaOrphan)
            .orderBy(asc(replicaOrphan.at))
            .limit(1);
        if (earliest === undefined) {
            return false;
        }

        // delete the rows of that time, children first
        await this.#write(async (transaction) => {
            // read the orphans of that time
            const rows = await transaction
                .select({ table: replicaOrphan.table, key: replicaOrphan.key })
                .from(replicaOrphan)
                .where(eq(replicaOrphan.at, earliest.at));
            const keys = Map.groupBy(rows, (row) => row.table);

            // delete the rows of each table
            for (const table of this.database.tables.toReversed()) {
                const orphans = (keys.get(table[TABLE].sqlName) ?? []).map((row) => row.key);
                await ReplicaSet.#deleteRows(transaction, table, orphans);
            }

            // delete the records of tables that a later release removed
            await transaction.delete(replicaOrphan).where(eq(replicaOrphan.at, earliest.at));
        });

        return true;
    }

    /** Report whether the database has an orphan. */
    async hasOrphans(): Promise<boolean> {
        const [row] = await this.database
            .select({ at: replicaOrphan.at })
            .from(replicaOrphan)
            .limit(1);

        return row !== undefined;
    }

    /** Write rows of replicas in one serialized transaction. */
    async #write(run: (transaction: DatabaseConnection) => Promise<void>): Promise<void> {
        await this.database.state.serialize(() =>
            this.database.transaction((transaction) =>
                transaction.log.asReplica(() => run(transaction)),
            ),
        );
    }

    /** Delete some rows of a table with their records as orphans. */
    static async #deleteRows(
        transaction: DatabaseConnection,
        table: Table,
        keys: readonly string[],
    ): Promise<void> {
        for (let start = 0; start < keys.length; start += KEY_BATCH) {
            const batch = keys.slice(start, start + KEY_BATCH);
            await transaction.remove(
                table,
                batch.map((key) => Key.parse(table, key)),
            );
            await transaction
                .delete(replicaOrphan)
                .where(
                    and(
                        eq(replicaOrphan.table, table[TABLE].sqlName),
                        inArray(replicaOrphan.key, batch),
                    ),
                );
        }
    }

    /** Find the orphans among some keys of a table. */
    async orphans(table: Table, keys: readonly string[]): Promise<ReadonlySet<string>> {
        const orphans = new Set<string>();
        for (let start = 0; start < keys.length; start += KEY_BATCH) {
            const batch = keys.slice(start, start + KEY_BATCH);
            const rows = await this.database
                .select({ key: replicaOrphan.key })
                .from(replicaOrphan)
                .where(
                    and(
                        eq(replicaOrphan.table, table[TABLE].sqlName),
                        inArray(replicaOrphan.key, batch),
                    ),
                );
            for (const row of rows) {
                orphans.add(row.key);
            }
        }

        return orphans;
    }

    /** Match the rows that became orphans or were adopted, by table. */
    #orphanChanges(changes: readonly Change[]): ReadonlyMap<Table, Condition> {
        // collect the keys by table
        const tables = new Map(
            this.database.tables.map((table) => [table[TABLE].sqlName, table] as const),
        );
        const keys = new Map<Table, Key[]>();
        for (const change of changes) {
            const image = Change.after(change) ?? Change.before(change);
            const { table: name, key } = ORPHAN_KEY.parse(image);
            const table = tables.get(name);
            if (table !== undefined) {
                const parsed = Key.parse(table, key);
                keys.set(table, [...(keys.get(table) ?? []), parsed]);
            }
        }

        return new Map([...keys].map(([table, changed]) => [table, Key.any(table, changed)]));
    }

    /** Match the rows of a table except orphans, as SQL. */
    static #isCurrent(table: Table): SQL {
        const { sqlName } = table[TABLE];
        const key = sql`'["' || ${sqlName} || '","' || ${table[TABLE].column("id")} || '"]'`;

        return sql`NOT EXISTS (SELECT 1 FROM ${replicaOrphan} WHERE ${replicaOrphan.table} = ${sqlName} AND ${replicaOrphan.key} = ${key})`;
    }

    /** Match the rows of a table keyed by a text `id` in the replicas a reader sees, as SQL. */
    static includes(table: Table, target: string, caller: Subject | undefined): SQL {
        // match the row's key in the replicas the reader sees
        const sqlName = table[TABLE].sqlName;
        const key = sql`'["' || ${sqlName} || '","' || ${table[TABLE].column("id")} || '"]'`;
        const seen = ReplicaSet.#seen(target, caller);

        return sql`EXISTS (SELECT 1 FROM ${replicaKey} INNER JOIN ${replicaSubscription} ON ${replicaSubscription.name} = ${replicaKey.name} AND ${replicaSubscription.scope} = ${replicaKey.scope} WHERE ${replicaKey.table} = ${sqlName} AND ${replicaKey.key} = ${key} AND ${seen})`;
    }

    /** Map the keys a reader's replicas include to the columns their source concealed. */
    static async keysIncluded(
        snapshot: Snapshot,
        table: Table,
        rows: readonly Row[],
        target: string,
        caller: Subject | undefined,
    ): Promise<ReadonlyMap<string, readonly string[]>> {
        // read the rows' keys in every replica
        const { sqlName } = table[TABLE];
        const tuples = rows.map((row) => [sqlName, Key.name(table, row)]);
        const keys = await snapshot.select(replicaKey, ["table", "key"], tuples);
        if (keys.length === 0) {
            return new Map();
        }

        // read which of those replicas the reader sees
        const seen = await snapshot.read(replicaSubscription).findMany({
            where: {
                name: { in: [...new Set(keys.map((row) => row.name))] },
                scope: { in: [...new Set(keys.map((row) => row.scope))] },
                OR: [
                    { audience: "reader", target },
                    ...(caller === undefined
                        ? []
                        : [{ audience: "caller" as const, subject: caller }]),
                ],
            },
        });
        const names = new Set(seen.map((row) => canonicalize([row.name, row.scope])));
        const included = keys.filter((row) => names.has(canonicalize([row.name, row.scope])));

        // conceal a column only where every replica with the key concealed it
        const concealed = new Map<string, readonly string[]>();
        for (const row of included) {
            const other = concealed.get(row.key);
            concealed.set(
                row.key,
                other === undefined
                    ? row.concealed
                    : other.filter((column) => row.concealed.includes(column)),
            );
        }

        return concealed;
    }

    /** Match the replicas a reader of a scope sees: decided for its readers, or the caller. */
    static #seen(target: string | SQLWrapper, caller: SubjectOperands | undefined): SQL {
        // match the replicas decided for the scope's readers, and those decided for the calling principal anywhere
        const isTarget = eq(replicaSubscription.target, target);
        const isReader = and(isTarget, eq(replicaSubscription.audience, "reader"));
        const isCaller =
            caller === undefined
                ? undefined
                : and(
                      eq(replicaSubscription.audience, "caller"),
                      eq(replicaSubscription.subjectPackageId, caller.packageId),
                      eq(replicaSubscription.subjectType, caller.type),
                      eq(replicaSubscription.subjectScope, caller.scope),
                      eq(replicaSubscription.subjectId, caller.id),
                      isNull(replicaSubscription.subjectRelation),
                  );

        return or(isReader, isCaller);
    }

    /** Bind a calling principal's fields by name, none for a reader alone. */
    static #subject(caller: Subject | undefined): Readonly<Record<string, string>> {
        return caller === undefined
            ? {}
            : {
                  packageId: caller.packageId,
                  type: caller.type,
                  scope: caller.scope,
                  id: caller.id,
              };
    }

    /** Match the replicas a reader or a calling principal sees, its operands bound by name. */
    static seen(value: (name: string) => SQLWrapper, isCaller: boolean): SQL {
        return ReplicaSet.#seen(
            value("target"),
            isCaller
                ? {
                      packageId: value("packageId"),
                      type: value("type"),
                      scope: value("scope"),
                      id: value("id"),
                  }
                : undefined,
        );
    }

    /** Take rows a database pruned out of every replica including them. */
    async release(table: Table, rows: readonly Row[]): Promise<void> {
        // write no bookkeeping in a database without replicas
        const { database } = this;
        if (!database.tables.includes(replicaKey) || rows.length === 0) {
            return;
        }

        // delete the rows' entries of every replica
        await database.delete(replicaKey).where(
            and(
                eq(replicaKey.table, table[TABLE].sqlName),
                inArray(
                    replicaKey.key,
                    rows.map((row) => Key.name(table, row)),
                ),
            ),
        );
    }

    /** List the replicas' tables by the scope their rows live in, or those a reader sees. */
    async tables(
        ...reader: [] | [target: string, caller: Subject | undefined]
    ): Promise<readonly ReplicaTables[]> {
        // list no replicas in a database without them
        const { database } = this;
        if (!database.tables.includes(replica)) {
            return [];
        }

        // reuse cached replica tables at unchanged commit versions
        const [target, caller] = reader;
        const cacheKey =
            target === undefined
                ? ""
                : caller === undefined
                  ? `\0${target}`
                  : `\0${target}\0${caller.packageId}\0${caller.type}\0${caller.scope}\0${caller.id}`;

        return await ReplicaSet.#cache(database).tables(database, cacheKey, async () => {
            // read what every replica stores, or those a reader sees by their subscriptions
            const rows =
                target === undefined
                    ? await REPLICA_TABLES.every.select(database)
                    : await (
                          caller === undefined ? REPLICA_TABLES.readers : REPLICA_TABLES.callers
                      ).select(database, { target, ...ReplicaSet.#subject(caller) });

            // list each replica's tables by the scopes their rows live in
            const byReplica = new Map<string, { scope: string; tables: string[] }>();
            for (const row of rows) {
                const key = `${row.name} ${row.scope} ${row.living}`;
                const entry = byReplica.get(key) ?? { scope: row.living, tables: [] };
                entry.tables.push(row.table);
                byReplica.set(key, entry);
            }

            return [...byReplica.values()];
        });
    }

    /** List the scopes whose rows of a table the replicas have, or those a reader sees. */
    async scopes(
        table: Table,
        ...reader: [] | [target: string, caller: Subject | undefined]
    ): Promise<string[]> {
        // take the scopes of the replicas with the table
        const sqlName = table[TABLE].sqlName;
        const records = await this.tables(...reader);

        return [
            ...new Set(
                records
                    .filter((record) => record.tables.includes(sqlName))
                    .map(({ scope }) => scope),
            ),
        ];
    }

    /** List the home position and tables of each replica past its first snapshot. */
    async reflections(): Promise<Reflection[]> {
        const { database } = this;

        return await ReplicaSet.#cache(database).reflections(database, async () => {
            const records = await database
                .select({
                    name: replica.name,
                    scope: replica.scope,
                    tables: replica.tables,
                    position: replicaPosition,
                })
                .from(replica)
                .leftJoin(replicaPosition, POSITIONED);

            return records.map(({ name, scope, tables, position }) => ({
                name,
                scope,
                position: position === null ? undefined : ReplicaRecord.origin(position),
                tables,
            }));
        });
    }

    /** List each replica's identity, source logs and replicated tables. */
    async recorded(): Promise<readonly RecordedReplica[]> {
        const { database } = this;

        return await ReplicaSet.#cache(database).recorded(database, async () =>
            database
                .select({
                    name: replica.name,
                    scope: replica.scope,
                    log: replicaPosition.log,
                    originLog: replicaPosition.originLog,
                    tables: replica.tables,
                })
                .from(replica)
                .innerJoin(replicaPosition, POSITIONED),
        );
    }

    /** Read one replica aggregate query's stored groups, cached per commit version. */
    async results(
        name: string,
        scope: string,
        query: string,
    ): Promise<readonly ReplicaResultRow[]> {
        // load and index all stored groups of this replica at the current commit version
        const { database } = this;
        const grouped = await ReplicaSet.#cache(database).results(
            database,
            name,
            scope,
            async () => {
                // read every stored group of this replica in one statement
                const rows = await database
                    .select({
                        query: replicaResult.query,
                        group: replicaResult.group,
                        values: replicaResult.values,
                        rows: replicaResult.rows,
                        averages: replicaResult.averages,
                    })
                    .from(replicaResult)
                    .where(and(eq(replicaResult.name, name), eq(replicaResult.scope, scope)));
                const map = new Map<string, ReplicaResultRow[]>();
                for (const row of rows) {
                    const list = map.get(row.query) ?? [];
                    list.push({
                        key: row.group,
                        group: GroupValues.parse(JSON.parse(row.group)),
                        values: row.values,
                        rows: row.rows,
                        averages: row.averages,
                    });
                    map.set(row.query, list);
                }

                return map;
            },
        );

        return grouped.get(query) ?? [];
    }

    /** Match a log, or a log at an epoch, that some replica here reflects. */
    static reflects(log: SQLWrapper, epoch?: SQLWrapper): SQL {
        // reflect the relaying source's home position, else the source's own
        const isRelayed = isNotNull(replicaPosition.originLog);
        const reflectedLog = sql`CASE WHEN ${isRelayed} THEN ${replicaPosition.originLog} ELSE ${replicaPosition.log} END`;
        const reflectedEpoch = sql`CASE WHEN ${isRelayed} THEN ${replicaPosition.originEpoch} ELSE ${replicaPosition.epoch} END`;
        const isAtEpoch = epoch === undefined ? sql`TRUE` : sql`${reflectedEpoch} = ${epoch}`;

        return sql`EXISTS (SELECT 1 FROM ${replica} INNER JOIN ${replicaPosition} ON ${POSITIONED} WHERE ${reflectedLog} = ${log} AND ${isAtEpoch})`;
    }

    /** Report whether a database replicates a scope, or the scope's rows of one table. */
    static async isReplicated(
        snapshot: Pick<Snapshot, "read">,
        scope: string,
        table?: Table,
    ): Promise<boolean> {
        // reuse the cached replicaScope index for live snapshots when the watch is complete
        const name = table?.[TABLE].sqlName;
        if (snapshot instanceof Snapshot) {
            const cached = await ReplicaSet.#cache(snapshot.database).isReplicated(
                snapshot,
                scope,
                name,
            );
            if (cached !== undefined) {
                return cached;
            }
        }

        // read one replica's row of the scope's rows of the table, or of any table
        const stored = await snapshot.read(replicaScope).findFirst({
            where: { living: scope, ...(name === undefined ? {} : { table: name }) },
        });

        return stored !== undefined;
    }

    /** List the rows of a table that this database has itself, without copies from another. */
    static async local<Stored extends Row>(
        snapshot: Snapshot,
        table: Table,
        rows: readonly Stored[],
    ): Promise<Stored[]> {
        // find the rows whose keys a replica has
        const { sqlName } = table[TABLE];
        const tuples = rows.map((row) => [sqlName, Key.name(table, row)]);
        const copies = await snapshot.select(replicaKey, ["table", "key"], tuples);
        const keys = new Set(copies.map(({ key }) => key));

        // find the scopes whose rows of the table a replica has whole
        const scopes = [...new Set(rows.map((row) => row["scope"]))].filter(
            (scope) => typeof scope === "string",
        );
        const isReplicated = await Promise.all(
            scopes.map((scope) => ReplicaSet.isReplicated(snapshot, scope, table)),
        );
        const homes = new Set<unknown>(
            scopes.filter((_scope, index) => isReplicated[index] === false),
        );

        return rows.filter(
            (row) =>
                !keys.has(Key.name(table, row)) &&
                (typeof row["scope"] !== "string" || homes.has(row["scope"])),
        );
    }

    /** Wait until the replicas including a scope reflect its home up to a position. */
    async wait(scope: string, position: LogPosition, signal: AbortSignal): Promise<void> {
        // read the replicas of the scope
        let replicas = await this.including([scope]);
        await this.waitMarked(async () => {
            if (replicas.length === 0) {
                replicas = await this.including([scope]);
            }

            return this.isAt(replicas, position);
        }, signal);
    }

    /** Wait until the replicas reach each watermark of their scopes. */
    async waitAfter(watermarks: readonly Watermark[], signal: AbortSignal): Promise<void> {
        // wait until the deadline
        const site = abortTrace.begin();
        const { clock, telemetry } = this.database.state.environment;
        const deadline = Deadline.request(telemetry.context.active(), clock);
        const waited = AbortSignal.any([signal, deadline.signal]);
        for (const watermark of watermarks) {
            // wait for the scope's replicas
            const replicas = await this.including([watermark.scope]);
            if (replicas.length > 0) {
                await this.waitAt(replicas, watermark, waited).catch((error: unknown) => {
                    // rethrow a cancel or a follow failure, and explain a passed deadline
                    abortTrace.throwIfAborted(signal, site);
                    if (!Deadline.isPassed(deadline.signal)) {
                        throw error;
                    }
                    throw SyncError.of(
                        "REPLICA_UNAVAILABLE",
                        `replica of '${watermark.scope}' is unavailable: behind sequence ${watermark.sequence}`,
                        { cause: error },
                    );
                });
            }
        }
    }

    /** Wait until some replicas arrived at a position, as their marks show. */
    async waitAt(
        replicas: readonly { readonly name: string; readonly scope: string }[],
        position: LogPosition,
        signal: AbortSignal,
    ): Promise<void> {
        await this.waitMarked(() => this.isAt(replicas, position), signal);
    }

    /** Wait until a check passes, checking at each mark change. */
    async waitMarked(check: () => Promise<boolean>, signal: AbortSignal): Promise<void> {
        // record where the wait begins
        const site = abortTrace.begin();
        const { database } = this;
        while (!signal.aborted) {
            // watch the marks before the check
            const changed = Promise.withResolvers<void>();
            const unwatch = database.tracker.watchMarked(() => changed.resolve());
            try {
                if (await check()) {
                    return;
                }
                await abortable(changed.promise, signal);
            } finally {
                unwatch();
            }
        }
        abortTrace.throwIfAborted(signal, site);
    }

    /** Report whether some replicas arrived at a position, skipping those of other logs. */
    async isAt(
        replicas: readonly { readonly name: string; readonly scope: string }[],
        position: LogPosition,
    ): Promise<boolean> {
        // refuse to wait on a replica whose follow failed
        for (const { name, scope } of replicas) {
            this.requireFollowed(name, scope);
        }

        // require each replica of the position's log to reach it
        const homes = await this.homes(replicas);
        const following = homes.filter(
            ({ home }) => home === undefined || home.log === position.log,
        );

        return following.length > 0 && ReplicaSet.late(homes, position).length === 0;
    }

    /** Read each replica's home position: its mark, or the one it recorded before any mark. */
    async homes(
        replicas: readonly { readonly name: string; readonly scope: string }[],
    ): Promise<ReplicaHome[]> {
        return await Promise.all(
            replicas.map(async ({ name, scope }) => ({
                name,
                scope,
                home:
                    ReplicaSet.position(this.marked(name, scope)) ??
                    (await this.origin(name, scope)),
            })),
        );
    }

    /** List the replicas yet to reach a position of the log they follow, or of none yet. */
    static late(homes: readonly ReplicaHome[], position: LogPosition): ReplicaHome[] {
        return homes.filter(
            ({ scope, home }) =>
                (home === undefined || home.log === position.log) &&
                !ReplicaSet.#isReached(home, scope, position),
        );
    }

    /** List the pulled replicas including some scopes' rows, in the scopes' order, each once. */
    async including(scopes: readonly string[]): Promise<ReplicaRegistration[]> {
        // reuse cached registrations at unchanged replica metadata commit versions
        const { database } = this;

        return ReplicaSet.#cache(database).including(database, scopes, async () => {
            // read every replica with the scopes' rows it includes, a database having a few replicas
            const keys = new Map(scopes.map((scope) => [Key.name(scopeTable, { scope }), scope]));
            const rows = await ReplicaSet.#including.select(database, {
                keys: JSON.stringify([...keys.keys()]),
            });

            // pair each pulled replica with the scopes it replicates and the scopes whose rows it includes,
            //  as a pushed one moves only once its publisher pushes
            const pulled = rows.filter((row) => row.replica_subscription?.direction !== "push");
            const pairs: { readonly scope: string; readonly record: ReplicaRegistration }[] = [];
            for (const {
                replica: registration,
                replica_subscription: subscription,
                replica_key: included,
                living,
            } of pulled) {
                const record = ReplicaSet.#merge(
                    registration,
                    subscription,
                    ReplicaSet.#readLiving(living),
                );
                const matched = [
                    ...ReplicaSet.#livingScopes(record).filter((scope) => scopes.includes(scope)),
                    ...(included === null ? [] : [found(keys, included.key)]),
                ];
                pairs.push(...matched.map((scope) => ({ scope, record })));
            }

            // list each replica once, in the order of the first scope it includes
            const ordered = scopes.flatMap((scope) => pairs.filter((pair) => pair.scope === scope));

            return [
                ...new Map(
                    ordered.map(({ record }) => [`${record.name} ${record.scope}`, record]),
                ).values(),
            ];
        });
    }

    /** Report whether a home position arrived at a position of its log, refusing older history. */
    static #isReached(
        origin: LogPosition | undefined,
        scope: string,
        position: LogPosition,
    ): boolean {
        // arrive nowhere before following the position's log
        if (origin === undefined || origin.log !== position.log) {
            return false;
        }
        // refuse a position of an outdated history
        else if (origin.epoch > position.epoch) {
            throw DatabaseError.of(
                "EPOCH_CONFLICT",
                `cannot follow '${scope}' from the position: newer epoch`,
            );
        }
        // arrive at the position within its epoch
        else {
            return origin.epoch === position.epoch && origin.sequence >= position.sequence;
        }
    }

    /** Read the failure that ended a replica's follow, absent while it follows. */
    failure(name: string, scope: string): Failure | undefined {
        const marked = this.marked(name, scope);

        return marked !== undefined && "failure" in marked ? marked.failure : undefined;
    }

    /** Refuse a replica whose follow failed: with the source's refusal, else as unavailable. */
    requireFollowed(name: string, scope: string): void {
        // throw a final failure
        const failure = this.failure(name, scope);
        if (failure !== undefined && Failure.isFinal(failure)) {
            throw Failure.error(failure);
        }
        // refuse a replica a transient failure stopped
        else if (failure !== undefined) {
            throw SyncError.of(
                "REPLICA_UNAVAILABLE",
                `replica '${name}' of '${scope}' is unavailable: its follow failed`,
                { cause: Failure.error(failure) },
            );
        }
    }

    /** Report whether a scope's replica is a complete snapshot, refusing a failed follow. */
    async isSynced(name: string, scope: string): Promise<boolean> {
        // refuse a replica whose follow failed
        this.requireFollowed(name, scope);

        const record = await this.find(name, scope);

        return record !== undefined && ReplicaRecord.origin(record) !== undefined;
    }

    /** Report whether a database's replica completed a run of exactly a subscription. */
    async isCurrent(subscription: SubscriptionRecord): Promise<boolean> {
        const recorded = await this.subscription(subscription.name, subscription.scope);

        return (
            recorded !== undefined &&
            JsonValue.equals(recorded, ReplicaSet.subscribed(subscription))
        );
    }

    /** Read the subscription a database's replica completed a run of, absent before its first. */
    async subscription(name: string, scope: string): Promise<SubscriptionRecord | undefined> {
        return (await this.find(name, scope))?.subscription;
    }

    /** Read a replica's home position, absent before its first snapshot. */
    async origin(name: string, scope: string): Promise<LogPosition | undefined> {
        const record = await this.find(name, scope);

        return record === undefined ? undefined : ReplicaRecord.origin(record);
    }

    /** Read a replica's home position as of a log position, absent once its rows moved since. */
    async originAt(
        followed: { readonly name: string; readonly scope: string },
        position: LogPosition,
    ): Promise<LogPosition | undefined> {
        const { database } = this;
        return await database.transaction(
            async (transaction) => {
                // read the replica's position writes since the position, in its log and epoch
                const head = await transaction.log.position();
                const isSameEpoch = head.log === position.log && head.epoch === position.epoch;
                const since = isSameEpoch
                    ? await transaction.log.read({
                          tables: [replicaPosition],
                          after: position.sequence,
                          scopes: [followed.scope],
                      })
                    : undefined;

                // read the origin while the replica's rows stayed as of the position
                const isMoved =
                    since === undefined ||
                    since.changes.some((change) => Change.image(change)["name"] === followed.name);

                return isMoved
                    ? undefined
                    : await new ReplicaSet(transaction).origin(followed.name, followed.scope);
            },
            { isReadOnly: true },
        );
    }

    /** Read a database's record of a named replica of a scope, absent before it follows. */
    async find(name: string, scope: string): Promise<ReplicaRecord | undefined> {
        // reuse cached record at unchanged replica metadata commit versions
        const { database } = this;

        return ReplicaSet.#cache(database).find(database, name, scope, async () => {
            // read the replica's registration with its position, its subscription and its living scopes
            const [record] = await database
                .select({
                    registration: replica,
                    position: replicaPosition,
                    subscription: replicaSubscription,
                    living: ReplicaSet.#livingText(database.dialect),
                })
                .from(replica)
                .innerJoin(replicaPosition, POSITIONED)
                .leftJoin(replicaSubscription, SUBSCRIBED)
                .where(and(eq(replica.name, name), eq(replica.scope, scope)));

            return record === undefined
                ? undefined
                : {
                      ...record.position,
                      ...ReplicaSet.#merge(
                          record.registration,
                          record.subscription,
                          ReplicaSet.#readLiving(record.living),
                      ),
                  };
        });
    }

    /** Read a replica's registration, absent before it follows. */
    async registration(name: string, scope: string): Promise<ReplicaRegistration | undefined> {
        // reuse it until a commit registers a replica again
        const { database } = this;

        return ReplicaSet.#cache(database).registration(database, name, scope, async () => {
            // read its row with its subscription and its living scopes
            const [record] = await database
                .select({
                    registration: replica,
                    subscription: replicaSubscription,
                    living: ReplicaSet.#livingText(database.dialect),
                })
                .from(replica)
                .leftJoin(replicaSubscription, SUBSCRIBED)
                .where(and(eq(replica.name, name), eq(replica.scope, scope)));

            return record === undefined
                ? undefined
                : ReplicaSet.#merge(
                      record.registration,
                      record.subscription,
                      ReplicaSet.#readLiving(record.living),
                  );
        });
    }

    /** Refuse relaying a replica before it has a position. */
    async requireRelayable(name: string, scope: string): Promise<void> {
        const record = await this.find(name, scope);
        if (record !== undefined && ReplicaRecord.origin(record) === undefined) {
            throw SyncError.of(
                "REPLICA_UNAVAILABLE",
                `replica of '${scope}' is unavailable: missing position yet`,
            );
        }
    }

    /** Wait until a publication's replicas are live. */
    async waitLive(
        publication: string,
        scopes: readonly string[],
        lag: number,
        signal: AbortSignal,
    ): Promise<ReplicaRegistration | undefined> {
        // check the scopes
        let stale: ReplicaRegistration | undefined;
        const waiting = this.waitMarked(async () => {
            const replicas = await this.including(scopes);
            stale = replicas.find(
                (each) =>
                    each.subscription?.publication === publication &&
                    !this.isLive(each.name, each.scope, lag),
            );

            return stale === undefined;
        }, signal);
        await waiting.catch((error: unknown) => {
            if (error !== signal.reason) {
                throw error;
            }
        });

        return stale;
    }

    /** Report whether a replica is live: a follow on any instance received a page within a lag. */
    isLive(name: string, scope: string, lag: number): boolean {
        const { database } = this;
        const marked = this.marked(name, scope);

        return (
            marked !== undefined &&
            "position" in marked &&
            database.state.clock.now() - marked.at < lag
        );
    }

    /** Mark a replica with the home position of a page, announced at once. */
    mark(followed: { readonly name: string; readonly scope: string }, position: LogPosition): void {
        const { database } = this;
        const marked: ReplicaMark = { position, at: database.state.clock.now() };
        database.tracker.mark(ReplicaSet.owner(followed.name, followed.scope), marked);
    }

    /** Mark a replica with the failure that ended its follow, announced at once. */
    fail(followed: { readonly name: string; readonly scope: string }, failure: Failure): void {
        const { database } = this;
        const marked: ReplicaMark = { failure, at: database.state.clock.now() };
        database.tracker.mark(ReplicaSet.owner(followed.name, followed.scope), marked);
    }

    /**
     * Remove a replica's failure as a new follow starts, announced at once.
     *
     * A failure from another instance stays until a newer mark replaces it.
     */
    resume(followed: { readonly name: string; readonly scope: string }): void {
        const owner = ReplicaSet.owner(followed.name, followed.scope);
        const marked = this.marked(followed.name, followed.scope);
        if (marked !== undefined && "failure" in marked) {
            this.database.tracker.unmark(owner);
        }
    }

    /** Refresh a replica's mark at a beat, announced with the tracker's heartbeat. */
    refresh(
        followed: { readonly name: string; readonly scope: string },
        position: LogPosition,
    ): void {
        const { database } = this;
        const marked: ReplicaMark = { position, at: database.state.clock.now() };
        database.tracker.refresh(ReplicaSet.owner(followed.name, followed.scope), marked);
    }

    /** Read a replica's latest mark across the live instances, absent before any. */
    marked(name: string, scope: string): ReplicaMark | undefined {
        // take the mark that arrived last across the instances
        const { database } = this;
        const marks = database.tracker
            .marks(ReplicaSet.owner(name, scope))
            .map((mark) => ReplicaMark.parse(mark));

        return marks.reduce<ReplicaMark | undefined>(
            (latest, mark) => (latest === undefined || mark.at > latest.at ? mark : latest),
            undefined,
        );
    }

    /** Read the home position of a mark, absent for a failure or no mark. */
    static position(mark: ReplicaMark | undefined): LogPosition | undefined {
        return mark !== undefined && "position" in mark ? mark.position : undefined;
    }

    /** Tell a listener each time a replica's marks change, until stopped. */
    watchMarked(
        followed: { readonly name: string; readonly scope: string },
        listener: () => void,
    ): () => void {
        const { database } = this;
        const owner = ReplicaSet.owner(followed.name, followed.scope);

        return database.tracker.watchMarked((marked) => {
            if (marked === owner) {
                listener();
            }
        });
    }

    /** Build the owner key a database's tracker marks a replica under. */
    static owner(name: string, scope: string): string {
        return `replica/${name}/${scope}`;
    }

    /** The read of every replica with the rows of some scopes it includes. */
    static readonly #including = new Statement((value, database) =>
        database
            .select({
                replica,
                replica_subscription: replicaSubscription,
                replica_key: replicaKey,
                living: ReplicaSet.#livingText(database.dialect),
            })
            .from(replica)
            .leftJoin(replicaSubscription, SUBSCRIBED)
            .leftJoin(
                replicaKey,
                and(
                    eq(replicaKey.name, replica.name),
                    eq(replicaKey.scope, replica.scope),
                    eq(replicaKey.table, scopeTable[TABLE].sqlName),
                    listed(replicaKey.key, value("keys")),
                ),
            ),
    );

    /** Select a replica's living scopes beside its row, as JSON text of table and scope pairs. */
    static #livingText(dialect: Dialect): SQL<string> {
        const of = and(eq(replicaScope.name, replica.name), eq(replicaScope.scope, replica.scope));

        return dialect === "sqlite"
            ? sql<string>`(SELECT json_group_array(json_array(${replicaScope.table}, ${replicaScope.living})) FROM ${replicaScope} WHERE ${of})`
            : sql<string>`(SELECT coalesce(json_agg(json_build_array(${replicaScope.table}, ${replicaScope.living})), '[]'::json)::text FROM ${replicaScope} WHERE ${of})`;
    }

    /** Read a replica's living scopes from their JSON text, each table's scopes sorted. */
    static #readLiving(stored: string): ReplicaLiving {
        // read the pairs, then list each table's scopes in order
        const pairs = schema
            .array(schema.tuple([schema.string(), schema.string()]))
            .parse(JSON.parse(stored));
        const living: Record<string, string[]> = {};
        for (const [table, scope] of pairs.toSorted(([, left], [, right]) =>
            left.localeCompare(right),
        )) {
            let scopes = living[table];
            if (scopes === undefined) {
                scopes = [];
                living[table] = scopes;
            }
            scopes.push(scope);
        }

        return living;
    }

    /** Sort each table's living scopes and leave out a table without any, as stale rows read. */
    static sortedLiving(living: ReplicaLiving): ReplicaLiving {
        return Object.fromEntries(
            Object.entries(living)
                .filter(([, scopes]) => scopes.length > 0)
                .map(([table, scopes]) => [
                    table,
                    scopes.toSorted((left, right) => left.localeCompare(right)),
                ]),
        );
    }

    /** List the scopes a replica's rows live in: its own and those its tables' rows live in. */
    static #livingScopes(record: Pick<ReplicaRegistration, "scope" | "living">): string[] {
        return [...new Set([record.scope, ...Object.values(record.living).flat()])];
    }

    /** Decide whether every table a record and the replica both have keeps its layout. */
    static isLaidOut(recorded: Layouts | null, layouts: Layouts): boolean {
        return (
            recorded !== null &&
            Object.entries(recorded).every(
                ([table, digest]) => layouts[table] === undefined || layouts[table] === digest,
            )
        );
    }

    /** List the subscriptions of a database's replicas in one direction. */
    static async subscriptions(
        reader: Pick<Snapshot, "read">,
        direction: ReplicaDirection,
    ): Promise<SubscriptionRecord[]> {
        const rows = await reader.read(replicaSubscription).findMany({ where: { direction } });

        return rows.map((row) => ReplicaSet.subscriptionOf(row));
    }

    /** Write a replica's subscription as the columns of its subscription row. */
    static subscriptionColumns(
        key: { readonly name: string; readonly scope: string },
        subscription: SubscriptionRecord,
        audience: PublicationAudience,
        direction: ReplicaDirection,
    ) {
        // store the subject in its columns, then complete the row
        const row = Table.values(replicaSubscription, {
            ...key,
            publication: subscription.publication,
            target: subscription.target,
            subject: subscription.subject ?? null,
            parameters: subscription.parameters,
            audience,
            direction,
        });

        return Table.completeRow(replicaSubscription, row);
    }

    /** Read the subscription a replica's subscription record stores. */
    static subscriptionOf(row: SelectRecord<typeof replicaSubscription>): SubscriptionRecord {
        const subject = row.subject ?? undefined;

        return {
            name: row.name,
            publication: row.publication,
            scope: row.scope,
            target: row.target,
            ...(subject === undefined ? {} : { subject }),
            parameters: row.parameters,
        };
    }

    /** Pick what a subscription follows, without where it resumes or its revision. */
    static subscribed(subscription: SubscriptionRecord): SubscriptionRecord {
        const { name, publication, scope, target, subject, parameters } = subscription;

        return {
            name,
            publication,
            scope,
            target,
            ...(subject === undefined ? {} : { subject }),
            parameters,
        };
    }

    /** Merge a replica's row with its subscription and living scopes. */
    static #merge(
        registration: Select<typeof replica>,
        subscription: Select<typeof replicaSubscription> | null,
        living: ReplicaLiving,
    ): ReplicaRegistration {
        return {
            ...registration,
            living,
            subscription:
                subscription === null
                    ? undefined
                    : ReplicaSet.subscriptionOf(Table.record(replicaSubscription, subscription)),
            audience:
                subscription === null
                    ? undefined
                    : PublicationAudience.parse(subscription.audience),
        };
    }
}
