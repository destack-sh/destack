import type { OpenCondition } from "../query/condition.ts";
import type { QueryOptions } from "../query/option.ts";
import { Key } from "../query/key.ts";
import { type CompositeName, type RecordImage, TABLE, type Table } from "../table/table.ts";
import type { Row } from "../table/row.ts";

/** The relational queries of one table's records as a view shows them, as Drizzle's `db.query`. */
export class RelationalQueryBuilder<Definition extends Table, Read = RecordImage<Definition>> {
    /** The queried table. */
    readonly #table: Definition;
    /** Read the rows meeting a condition on columns through the view. */
    readonly #rows: (query: QueryOptions) => Promise<Row[]>;
    /** Read one row by its key through the view, null when absent. */
    readonly #row: (key: Key) => Promise<Row | null>;
    /** Report whether any row meets a condition through the view, absent to scan one row. */
    readonly #exists: ((where: OpenCondition) => Promise<boolean>) | undefined;

    /** Query a table through a view's scan and point reads, which take and give rows. */
    constructor(
        table: Definition,
        rows: (query: QueryOptions) => Promise<Row[]>,
        row: (key: Key) => Promise<Row | null>,
        exists?: (where: OpenCondition) => Promise<boolean>,
    ) {
        // store the table and the view callbacks
        this.#table = table;
        this.#rows = rows;
        this.#row = row;
        this.#exists = exists;
    }

    /** Read the records meeting a condition, ordered and bounded as asked. */
    async findMany(
        options: QueryOptions<NoInfer<Read>, CompositeName<Definition>> = {},
    ): Promise<Read[]> {
        const rows = await this.#rows(this.rowQuery(options));

        return rows.map((row) => this.#record(row));
    }

    /** Read the first record meeting a condition, a key's record by one point read. */
    async findFirst(
        options: Omit<QueryOptions<NoInfer<Read>, CompositeName<Definition>>, "limit"> = {},
    ): Promise<Read | undefined> {
        // read a key's row by one point read and verify any extra scalar filters in memory
        const query = this.rowQuery(options);
        const split = Key.split(this.#table, query.where ?? {});
        if (split !== undefined) {
            const row = await this.#row(split.key);
            if (
                row === null ||
                split.rest.some(([property, expected]) => row[property] !== expected)
            ) {
                return undefined;
            }

            return this.#record(row);
        }

        // read the first of the ordered rows
        const [first] = await this.#rows({ ...query, limit: 1 });

        return first === undefined ? undefined : this.#record(first);
    }

    /** Report whether any record meets a condition. */
    async exists(
        options: Pick<QueryOptions<NoInfer<Read>, CompositeName<Definition>>, "where"> = {},
    ): Promise<boolean> {
        if (this.#exists !== undefined) {
            const { where = {} } = this.rowQuery(options);

            return await this.#exists(where);
        }

        return (await this.findFirst(options)) !== undefined;
    }

    /** Write a query on records as one on rows, each composite on its columns. */
    protected rowQuery(options: QueryOptions<Read, CompositeName<Definition>>): QueryOptions {
        // write the condition and the order on each composite's columns
        const table = this.#table[TABLE];
        const { where, orderBy, limit } = options;

        return {
            ...(where === undefined ? {} : { where: table.condition(where) }),
            ...(orderBy === undefined ? {} : { orderBy: table.order(orderBy) }),
            ...(limit === undefined ? {} : { limit }),
        };
    }

    /** Read a row as its record. */
    #record(row: Row): Read {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the view's reads give the table's records
        return this.#table[TABLE].record(row) as Read;
    }
}
