import { and, combine, fill, render, sql, SQL, type SQLWrapper } from "../sql/index.ts";
import { Order, type OrderRange } from "./order.ts";
import { type Select, TABLE, type Table } from "../table/table.ts";
import type { DatabaseDriver } from "../database/driver.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { ColumnCipher } from "../database/encryption.ts";
import { Projection, type Selection, type SelectionResult } from "./selection.ts";
import { selectBesideHead, splitHead } from "../log/position.ts";

/** How a join treats unmatched rows: inner drops them, left includes the source's. */
type JoinKind = "inner" | "left";

/** A joined table and its condition. */
interface Join {
    /** How unmatched rows stay. */
    readonly kind: JoinKind;
    /** The joined table. */
    readonly table: Table;
    /** The join condition. */
    readonly on: SQLWrapper;
}

/** What a selection reads, filters, groups, orders and limits. */
interface SelectState {
    /** The driver running the query. */
    readonly driver: DatabaseDriver;
    /** The source table. */
    readonly source: Table;
    /** The selected fields. */
    readonly fields: Selection;
    /** Whether joins add each joined table's columns to the fields. */
    readonly isAutomatic: boolean;
    /** Whether duplicate rows are removed. */
    readonly isDistinct: boolean;
    /** The joins in evaluation order. */
    readonly joins: readonly Join[];
    /** The row predicate. */
    readonly where: SQLWrapper | undefined;
    /** The grouping expressions. */
    readonly groups: readonly SQLWrapper[];
    /** The group predicate. */
    readonly having: SQLWrapper | undefined;
    /** The ordering expressions. */
    readonly order: readonly SQLWrapper[];
    /** The ranges read in turn, none for one read. */
    readonly ranges: readonly OrderRange[];
    /** The most rows returned. */
    readonly limit: number | undefined;
    /** The rows skipped. */
    readonly offset: number | undefined;
}

/** A typed selection, a new query for each step, awaited for its rows. */
export class SelectQuery<
    Result extends object,
    Fields extends Selection = Selection,
    NullableTables extends string = never,
    Automatic extends boolean = false,
>
    implements PromiseLike<Result[]>, SQLWrapper
{
    /** The inferred types. */
    declare readonly _: {
        readonly result: Result;
        readonly fields: Fields;
        readonly nullable: NullableTables;
        readonly automatic: Automatic;
    };
    /** What the query reads, filters, groups, orders and limits. */
    readonly state: SelectState;

    /** Create the query. */
    constructor(state: SelectState) {
        this.state = state;
    }

    /** Filter rows before grouping. */
    where(
        predicate: SQLWrapper | undefined,
    ): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, where: predicate });
    }

    /** Include matching rows from another table. */
    innerJoin<Joined extends Table>(
        table: Joined,
        on: SQLWrapper,
    ): SelectQuery<
        SelectionResult<JoinFields<Fields, Joined, Automatic>, NullableTables>,
        JoinFields<Fields, Joined, Automatic>,
        NullableTables,
        Automatic
    > {
        return new SelectQuery(this.#join("inner", table, on));
    }

    /** Include matching or null rows from another table. */
    leftJoin<Joined extends Table>(
        table: Joined,
        on: SQLWrapper,
    ): SelectQuery<
        SelectionResult<
            JoinFields<Fields, Joined, Automatic>,
            NullableTables | Joined[typeof TABLE]["name"]
        >,
        JoinFields<Fields, Joined, Automatic>,
        NullableTables | Joined[typeof TABLE]["name"],
        Automatic
    > {
        return new SelectQuery(this.#join("left", table, on));
    }

    /** Group rows by expressions. */
    groupBy(...expressions: SQLWrapper[]): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, groups: expressions });
    }

    /** Filter grouped rows. */
    having(
        predicate: SQLWrapper | undefined,
    ): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, having: predicate });
    }

    /** Order rows by expressions. */
    orderBy(...expressions: SQLWrapper[]): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, order: expressions });
    }

    /** Read the rows of some ranges in turn. */
    within(ranges: readonly OrderRange[]): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, ranges });
    }

    /** Return at most a number of rows. */
    limit(count: number): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, limit: count });
    }

    /** Skip a number of rows. */
    offset(count: number): SelectQuery<Result, Fields, NullableTables, Automatic> {
        return new SelectQuery({ ...this.state, offset: count });
    }

    /** Read the first row, if any. */
    async get(): Promise<Result | undefined> {
        const [row] = await this.limit(1).execute();

        return row;
    }

    /** Read every row, decoded by the query's selection, nullable joined groups missing as null. */
    async execute(): Promise<Result[]> {
        // run the query, then decode its rows
        const { driver } = this.state;
        const rows = await driver.values(
            fill(render(this.#sql(this.#projection()), driver.dialect, driver.state)),
        );

        return this.decode(rows, driver.dialect, driver.state.cipher);
    }

    /** Read every row with the log's head they were read at, in one statement. */
    async withHead(): Promise<{
        readonly epoch: string;
        readonly sequence: number;
        readonly rows: Result[];
    }> {
        // read the numbered rows beside the head, then decode them
        const { driver } = this.state;
        const statement = selectBesideHead(this.numbered(), driver.dialect);
        const read = await driver.values(fill(render(statement, driver.dialect, driver.state)));
        const { epoch, sequence, rows } = splitHead(read);

        return { epoch, sequence, rows: this.decode(rows, driver.dialect, driver.state.cipher) };
    }

    /** Decode the query's rows in a dialect, nullable joined groups missing as null. */
    decode(rows: unknown[][], dialect: Dialect, cipher: ColumnCipher | undefined): Result[] {
        const nullable = new Set(
            this.state.joins
                .filter((join) => join.kind === "left")
                .map((join) => join.table[TABLE].sqlName),
        );

        return this.#projection().decode<Result>(rows, dialect, nullable, cipher);
    }

    /** Embed the query as a subquery, such as in `inArray` or `exists`. */
    getSQL(): SQL {
        return this.#sql(this.#projection());
    }

    /** Embed the query with each row's place in its order as a last `ordinal` column. */
    numbered(): SQL {
        // refuse a distinct query, which the ordinal would make distinct by row
        if (this.state.isDistinct) {
            throw new TypeError("a distinct query cannot number its rows");
        }

        return this.#sql(this.#projection(), true);
    }

    /** Await the rows. */
    then<Fulfilled = Result[], Rejected = never>(
        fulfilled?: ((value: Result[]) => Fulfilled | PromiseLike<Fulfilled>) | null,
        rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
    ): PromiseLike<Fulfilled | Rejected> {
        return this.execute().then(fulfilled, rejected);
    }

    /** Add a join, and the joined table's columns to an automatic selection. */
    #join(kind: JoinKind, table: Table, on: SQLWrapper): SelectState {
        const fields = this.state.isAutomatic
            ? { ...this.state.fields, [table[TABLE].name]: table }
            : this.state.fields;

        return { ...this.state, fields, joins: [...this.state.joins, { kind, table, on }] };
    }

    /** Flatten the selected fields, reusing a table's cached projection when automatic. */
    #projection(): Projection {
        const isBare = this.state.isAutomatic && this.state.joins.length === 0;

        return isBare
            ? this.state.driver.state.projection(this.state.source)
            : new Projection(this.state.fields);
    }

    /** Write the query as SQL, one read for each range. */
    #sql(projection: Projection, isNumbered = false): SQL {
        // read the ranges in turn up to the limit
        const { ranges, limit, offset, where, order } = this.state;
        const zero = isNumbered ? sql.raw("0") : undefined;
        if (ranges.length > 0 && limit !== undefined && offset === undefined) {
            return Order.union(ranges, limit, (range, start) =>
                this.#read(projection, and(range.where, where), range.order, start ?? zero),
            );
        }

        // read every row at once
        const within = ranges.map((range) => range.where);
        const condition = within.length === 0 ? where : and(combine(within, "OR"), where);

        return this.#read(projection, condition, order, zero);
    }

    /** Write one read of the matching rows, numbered from a start. */
    #read(
        projection: Projection,
        where: SQLWrapper | undefined,
        order: readonly SQLWrapper[],
        start: SQL | undefined,
    ): SQL {
        // select the fields from the source, numbered by the order after them
        const state = this.state;
        const by =
            order.length === 0 ? sql`` : sql`ORDER BY ${sql.join([...order], sql.raw(", "))}`;
        const ordinal =
            start === undefined ? sql`` : sql`, ${start} + ROW_NUMBER() OVER (${by}) AS ordinal`;
        const clauses: SQL[] = [
            sql`SELECT ${sql.raw(state.isDistinct ? "DISTINCT " : "")}${projection.sql()}${ordinal} FROM ${from(state.source)}`,
        ];

        // join, filter, group and order
        for (const join of state.joins) {
            clauses.push(
                sql` ${sql.raw(join.kind === "inner" ? "INNER JOIN" : "LEFT JOIN")} ${from(join.table)} ON ${join.on}`,
            );
        }
        if (where !== undefined) {
            clauses.push(sql` WHERE ${where}`);
        }
        if (state.groups.length > 0) {
            clauses.push(sql` GROUP BY ${sql.join(state.groups, sql.raw(", "))}`);
        }
        if (state.having !== undefined) {
            clauses.push(sql` HAVING ${state.having}`);
        }
        if (order.length > 0) {
            clauses.push(sql` ${by}`);
        }

        // limit and skip, SQLite requiring a limit before an offset
        if (state.limit !== undefined) {
            clauses.push(sql` LIMIT ${state.limit}`);
        } else if (state.offset !== undefined && state.driver.dialect === "sqlite") {
            clauses.push(sql` LIMIT -1`);
        }
        if (state.offset !== undefined) {
            clauses.push(sql` OFFSET ${state.offset}`);
        }

        return sql.join(clauses);
    }
}

/** A selection awaiting its source table. */
export class SelectBuilder<Fields extends Selection | undefined = undefined> {
    /** The driver running the query. */
    readonly driver: DatabaseDriver;
    /** The explicitly selected fields, absent to select the source's records. */
    readonly fields: Fields | undefined;
    /** Whether duplicate rows are removed. */
    readonly isDistinct: boolean;

    /** Create the builder. */
    constructor(driver: DatabaseDriver, fields: Fields | undefined, isDistinct: boolean) {
        this.driver = driver;
        this.fields = fields;
        this.isDistinct = isDistinct;
    }

    /** Select rows from a table. */
    from<Source extends Table>(
        table: Source,
    ): SelectQuery<
        Fields extends Selection ? SelectionResult<Fields> : Select<Source>,
        Fields extends Selection ? Fields : Record<Source[typeof TABLE]["name"], Source>,
        never,
        Fields extends Selection ? false : true
    > {
        return new SelectQuery({
            driver: this.driver,
            source: table,
            fields: this.fields ?? { [table[TABLE].name]: table },
            isAutomatic: this.fields === undefined,
            isDistinct: this.isDistinct,
            joins: [],
            where: undefined,
            groups: [],
            having: undefined,
            order: [],
            ranges: [],
            limit: undefined,
            offset: undefined,
        });
    }
}

/** Render a table where a query reads it: an alias after the table it renames. */
export function from(table: Table): SQL {
    const source = table[TABLE].source;

    return source === undefined ? sql`${table}` : sql`${source} AS ${table}`;
}

/** Add a joined table to an automatic selection. */
type JoinFields<
    Fields extends Selection,
    Joined extends Table,
    Automatic extends boolean,
> = Automatic extends true ? Fields & Record<Joined[typeof TABLE]["name"], Joined> : Fields;
