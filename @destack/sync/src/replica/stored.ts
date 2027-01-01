import {
    and,
    Change,
    type Condition,
    eq,
    inArray,
    Key,
    sql,
    type SQL,
    TABLE,
    type Table,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { schema } from "@destack/schema";
import { type Audience, Watch } from "../feed/audience.ts";
import { ReplicaSet } from "./set.ts";
import { replicaKey } from "./table.ts";

/** The table and key of a stored row, among the other columns. */
const REPLICA_KEY = schema.looseObject({ table: schema.string(), key: schema.string() });

/** The keys of one read, below the 32,766 parameters of an SQLite statement. */
const KEY_BATCH = 1000;

/** The rows of closed queries, for offline use. */
export class StoredRows {
    /** The database of the rows. */
    readonly database: DatabaseConnection;

    /** Read the stored rows of a database. */
    constructor(database: DatabaseConnection) {
        this.database = database;
    }

    /** Hide the stored rows from an audience. */
    exclude(audience: Audience): Audience {
        const stored = Watch.of(replicaKey, "every", ReplicaSet.storedNames);

        return {
            ...audience,
            get key() {
                return `${audience.key}:followed`;
            },
            watches: (tables) => [...audience.watches(tables), stored],
            candidates: async (table, extent, permission, scopes) => {
                // hide the stored rows, if any
                const candidates = await audience.candidates(table, extent, permission, scopes);
                if (extent === "all" || !(await this.isAny())) {
                    return candidates;
                }
                const followed = StoredRows.#followed(table);

                return candidates === "all" ? followed : sql`(${candidates} AND ${followed})`;
            },
            readable: async (table, permission, where) => {
                const readable = await audience.readable(table, permission, where);

                return (await this.isAny())
                    ? sql`(${readable} AND ${StoredRows.#followed(table)})`
                    : readable;
            },
            visible: async (table, rows, position, permission) => {
                const [visible, keys] = await Promise.all([
                    audience.visible(table, rows, position, permission),
                    this.keys(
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
                const conditions = this.#changed(
                    changes.filter((change) => Watch.matches([stored], change)),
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

    /** Find the stored rows among some keys of a table. */
    async keys(table: Table, names: readonly string[]): Promise<ReadonlySet<string>> {
        // skip a database without stored rows
        if (names.length === 0 || !(await this.isAny())) {
            return new Set();
        }

        // read the replicas of each key in batches
        const rows: { readonly name: string; readonly key: string }[] = [];
        for (let start = 0; start < names.length; start += KEY_BATCH) {
            const batch = names.slice(start, start + KEY_BATCH);
            const read = await this.database
                .select({ name: replicaKey.name, key: replicaKey.key })
                .from(replicaKey)
                .where(
                    and(eq(replicaKey.table, table[TABLE].sqlName), inArray(replicaKey.key, batch)),
                );
            rows.push(...read);
        }

        // leave out the followed rows
        const followed = new Set(
            rows.filter((row) => !ReplicaSet.isStoredName(row.name)).map((row) => row.key),
        );

        return new Set(rows.map((row) => row.key).filter((key) => !followed.has(key)));
    }

    /** Report whether the database has a stored row. */
    async isAny(): Promise<boolean> {
        const [row] = await this.database
            .select({ name: replicaKey.name })
            .from(replicaKey)
            .where(ReplicaSet.isStored())
            .limit(1);

        return row !== undefined;
    }

    /** Match the rows of the changed keys, by table. */
    #changed(changes: readonly Change[]): ReadonlyMap<Table, Condition> {
        // collect the keys by table
        const tables = new Map(
            this.database.tables.map((table) => [table[TABLE].sqlName, table] as const),
        );
        const keys = new Map<Table, Key[]>();
        for (const change of changes) {
            const image = Change.after(change) ?? Change.before(change);
            const { table: name, key } = REPLICA_KEY.parse(image);
            const table = tables.get(name);
            if (table !== undefined) {
                const parsed = Key.parse(table, key);
                keys.set(table, [...(keys.get(table) ?? []), parsed]);
            }
        }

        return new Map([...keys].map(([table, changed]) => [table, Key.any(table, changed)]));
    }

    /** Match the rows of a table except stored rows, as SQL. */
    static #followed(table: Table): SQL {
        // read the replicas of the row
        const { sqlName } = table[TABLE];
        const key = sql`'["' || ${sqlName} || '","' || ${table[TABLE].column("id")} || '"]'`;
        const of = sql`FROM ${replicaKey} WHERE ${replicaKey.table} = ${sqlName} AND ${replicaKey.key} = ${key}`;

        return sql`(NOT EXISTS (SELECT 1 ${of} AND ${ReplicaSet.isStored()}) OR EXISTS (SELECT 1 ${of} AND NOT ${ReplicaSet.isStored()}))`;
    }
}
