import type { DatabaseConnection } from "../database/connection.ts";
import { PreparedQuery } from "../query/prepared.ts";
import { Condition } from "../query/condition.ts";
import { Key } from "../query/key.ts";
import { Namespace } from "../query/namespace.ts";
import { TABLE, type Table } from "../table/table.ts";
import type { Row } from "../table/row.ts";
import type { LogPosition } from "./position.ts";

/** The committed rows a transaction read, by primary key, each read once. */
export class IdentityMap {
    /** The position its transaction started at, null for reads outside one. */
    readonly base: LogPosition | null;
    /** The committed rows read so far by key name, null for a missing row. */
    readonly #rows = new Map<string, Row | null>();

    /** Keep the committed rows of a transaction started at a position, or of reads outside one. */
    constructor(base: LogPosition | null) {
        this.base = base;
    }

    /** Read the committed rows of some keys, the ones not read before in one statement. */
    async read(
        database: DatabaseConnection,
        table: Table,
        keys: readonly Key[],
    ): Promise<(Row | null)[]> {
        // find the keys not read before
        const named = keys.map((key): [string, Key] => [Key.name(table, key), key]);
        const missing = named.filter(([name]) => !this.#rows.has(name)).map(([, key]) => key);

        // read the missing rows whole in one statement, remembering absent ones as null
        if (missing.length > 0) {
            const where = Condition.resolve(Key.any(table, missing), Namespace.fields(table));
            const { prepared, literals } = database.state.preparedQueries.matching(
                table,
                where,
                "committed",
                (rendered, slots) =>
                    PreparedQuery.of(
                        database.select().from(table).where(rendered),
                        table[TABLE].columns,
                        slots,
                        database,
                    ),
            );
            const rows = await prepared.rows<Row>(database, literals);
            for (const key of missing) {
                this.#rows.set(Key.name(table, key), null);
            }
            for (const row of rows) {
                this.#rows.set(Key.name(table, row), row);
            }
        }
        // record the table on a tracking connection without a statement
        else {
            database.driver.reads?.add(table[TABLE].sqlName);
        }

        return named.map(([name]) => this.#rows.get(name) ?? null);
    }
}
