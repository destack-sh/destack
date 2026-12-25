import { sql, type SQL } from "../sql/index.ts";
import { mapValues } from "@destack/schema";
import { TABLE, type Table } from "../table/table.ts";
import type { Row } from "../table/row.ts";
import type { Column, ColumnValue } from "../table/column.ts";
import type { ColumnCipher } from "../database/encryption.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { decodeColumn, decodeValue } from "./selection.ts";
import type { DatabaseConnection } from "../database/connection.ts";
import { DatabaseError } from "../error/error.ts";
import { Expression } from "../expression/expression.ts";
import { Comparable, Condition } from "./condition.ts";
import { Order, type OrderRange } from "./order.ts";
import type { Path, Relation, Relations, TreePath } from "./relation.ts";
import { FindOptions, type FindResult, type Model, type ConditionOf } from "./model.ts";

/** The most parent values one statement reads rows for, a parameter each. */
const BATCH = 500;

/** The parent rows a level reads rows for: the path joining them and the parents' values. */
interface Link {
    /** How the rows join their parent rows. */
    readonly path: Path;
    /** The parent rows' joined values, in JSON form, by their name. */
    readonly values: ReadonlyMap<string, Comparable>;
}

/** One batch of parents a statement reads rows for. */
interface Parents {
    /** How the rows join their parent rows. */
    readonly join: Join;
    /** The parents' joined values, in JSON form. */
    readonly values: readonly Comparable[];
}

/** One row a level read: its values, and the parent value it was read for. */
interface Read {
    /** The row's table columns. */
    readonly columns: Row;
    /** The row's columns and extras, then its includes. */
    readonly row: Record<string, unknown>;
    /** The parent value's name, absent for a root. */
    readonly parent: string | undefined;
}

/** The column of a level's rows that its related rows join on. */
interface Parent {
    /** The column, by property. */
    readonly name: string;
    /** The column. */
    readonly column: Column;
}

/** Relational reads of a schema's named tables. */
export type Queries<Models extends Readonly<Record<string, Model>>> = {
    readonly [Name in keyof Models]: ModelQueryBuilder<Models[Name]>;
};

/** Relational reads of one table. */
export class ModelQueryBuilder<Entity extends Model = Model> {
    /** The connection reading the rows. */
    readonly #connection: DatabaseConnection;
    /** The read table. */
    readonly #table: Table;
    /** The relations that `with`, conditions and extras follow. */
    readonly #relations: Relations;

    /** Read a table through a connection by its relations. */
    constructor(connection: DatabaseConnection, table: Table, relations: Relations) {
        this.#connection = connection;
        this.#table = table;
        this.#relations = relations;
    }

    /** Read each table the relations relate through a connection. */
    static of<Models extends Readonly<Record<string, Model>>>(
        connection: DatabaseConnection,
        relations: Relations<Models>,
    ): Queries<Models> {
        return mapValues<Readonly<Record<string, Table>>, Queries<Models>>(
            relations.tables,
            (table) => new ModelQueryBuilder(connection, table, relations),
        );
    }

    /** Read the rows meeting the options, each with its included relations. */
    async findMany<const Options extends FindOptions<Entity> = {}>(
        options?: Options & { readonly where?: ConditionOf<Entity> },
    ): Promise<FindResult<Entity, Options>[]> {
        const rows = await this.#find(FindOptions.parse(options ?? {}));

        return rows.map((row) =>
            mapValues<Record<string, unknown>, FindResult<Entity, Options>>(row, (value) => value),
        );
    }

    /** Read the first row meeting the options, with its included relations. */
    async findFirst<const Options extends Omit<FindOptions<Entity>, "limit"> = {}>(
        options?: Options & { readonly where?: ConditionOf<Entity> },
    ): Promise<FindResult<Entity, Options> | undefined> {
        const [first] = await this.#find({ ...FindOptions.parse(options ?? {}), limit: 1 });

        return first === undefined
            ? undefined
            : mapValues<Record<string, unknown>, FindResult<Entity, Options>>(
                  first,
                  (value) => value,
              );
    }

    /** Read the rows a relation relates to some rows of this table, meeting its condition. */
    async related(relation: Relation, rows: readonly Row[]): Promise<Row[]> {
        // read the related rows of every distinct parent value at once
        const parent = parentOf(this.#table, relation.on);
        const values = new Map<string, Comparable>();
        for (const row of rows) {
            const value = parentValue(parent, { columns: row, row, parent: undefined });
            if (value !== undefined) {
                values.set(nameOf(value), value);
            }
        }
        const link = { path: relation.on, values };
        const reads = await read(
            this.#connection,
            this.#relations,
            relation.table,
            related(relation, {}),
            link,
        );

        return reads.map((entry) => entry.columns);
    }

    /** Read the rows of a level, wrapping multi-level includes in one read transaction. */
    async #find(options: FindOptions): Promise<Record<string, unknown>[]> {
        // read a single table directly without opening a read transaction
        if (FindOptions.includes(options).length === 0) {
            const reads = await read(this.#connection, this.#relations, this.#table, options);

            return reads.map((entry) => entry.row);
        }

        // read a table and its included relations in one consistent read transaction
        return await this.#connection.transaction(
            async (transaction) => {
                const reads = await read(transaction, this.#relations, this.#table, options);

                return reads.map((entry) => entry.row);
            },
            { isReadOnly: true },
        );
    }
}

/** One level of a relational read: the statement selecting a table's rows and their decoding. */
class Level {
    /** The read table. */
    readonly table: Table;
    /** The most rows selected, per parent below a root. */
    readonly #limit: number | undefined;
    /** Whether included relations extend each decoded row after this level's read. */
    readonly #hasIncludes: boolean;
    /** The table's columns, by property, in selection order. */
    readonly #columns: readonly (readonly [string, Column])[];
    /** The extras as selected, by name, after the columns. */
    readonly #extras: readonly (readonly [string, SQL])[];
    /** The selected columns and extras, each under its position's alias. */
    readonly #fields: readonly SQL[];
    /** The ORDER BY list, completed by the key. */
    readonly #order: SQL;
    /** The condition the rows meet. */
    readonly #where: SQL;
    /** The index ranges of the first rows. */
    readonly #ranges: readonly OrderRange[];

    /** Render a level's selection, order and condition in the table's namespace. */
    constructor(relations: Relations, table: Table, options: FindOptions) {
        // select the columns and extras
        const extras = options.extras ?? {};
        const namespace = relations.namespace(table, extras);
        this.table = table;
        this.#limit = options.limit;
        this.#hasIncludes = FindOptions.includes(options).length > 0;
        this.#columns = Object.entries(table[TABLE].columns);
        this.#extras = Object.entries(extras).map(([name, expression]) => [
            name,
            Expression.select(expression, table, namespace),
        ]);

        // alias each field by its position
        const values = [
            ...this.#columns.map(([, column]) => column),
            ...this.#extras.map(([, value]) => value),
        ];
        this.#fields = values.map(
            (value, index) => sql`${value} AS ${sql.identifier(`f${index}`)}`,
        );

        // order by the options and the key, and render the condition
        const order = Order.complete(Order.of(options.orderBy ?? {}), table);
        Order.require(order, table, namespace);
        const where = table[TABLE].condition(options.where ?? {});
        this.#where = Condition.render(where, table, namespace);
        this.#order = sql.join(Order.render(order, table, namespace), sql.raw(", "));
        this.#ranges = Order.ranges(order, table, undefined, namespace);
    }

    /** Read the level's rows, one statement per batch of parent values below a root. */
    async select(connection: DatabaseConnection, link: Link | undefined): Promise<Read[]> {
        // read a root's rows in one statement
        const { dialect } = connection;
        const { cipher } = connection.state;
        if (link === undefined) {
            const rows = await connection.values(this.statement(undefined));

            return rows.map((values) => this.decode(values, undefined, dialect, cipher));
        }

        // read the rows of each batch of parents
        const join = Join.of(this.table, link.path);
        const reads: Read[] = [];
        for (const values of batches([...link.values.values()], BATCH)) {
            const rows = await connection.values(this.statement({ join, values }));
            for (const row of rows) {
                reads.push(this.decode(row, join, dialect, cipher));
            }
        }

        return reads;
    }

    /** Render the statement reading the rows, of one batch of parents below a root. */
    statement(parents: Parents | undefined): SQL {
        // select the fields, then the parent value when joined
        const parent =
            parents === undefined
                ? []
                : [sql`${parents.join.selected} AS ${sql.identifier("parent")}`];
        const selected = sql.join([...this.#fields, ...parent], sql.raw(", "));

        // read the rows meeting the condition, of the batch's parents when joined
        const where =
            parents === undefined
                ? this.#where
                : sql`${this.#where} AND ${parents.join.filter(parents.values)}`;
        const source = sql`FROM ${this.table}${parents?.join.from(parents.values) ?? sql``} WHERE ${where}`;
        const limit = this.#limit;

        // read every row
        if (limit === undefined) {
            return sql`SELECT ${selected} ${source} ORDER BY ${this.#order}`;
        }
        // read a root's first rows
        else if (parents === undefined) {
            return Order.union(this.#ranges, limit, (range, start) => {
                const by = sql`ORDER BY ${sql.join([...range.order], sql.raw(", "))}`;
                const ordinal =
                    start === undefined
                        ? sql``
                        : sql`, ${start} + ROW_NUMBER() OVER (${by}) AS ordinal`;

                return sql`SELECT ${selected}${ordinal} ${source} AND ${range.where} ${by} LIMIT ${limit}`;
            });
        }
        // read each parent's first rows, ranked within its parent's rows
        else {
            const rank = sql.identifier("rank");
            const ranked = sql`SELECT ${selected}, ROW_NUMBER() OVER (PARTITION BY ${parents.join.selected} ORDER BY ${this.#order}) AS ${rank} ${source}`;

            return sql`SELECT * FROM (${ranked}) AS ${sql.identifier("ranked")} WHERE ${rank} <= ${limit} ORDER BY ${rank}`;
        }
    }

    /** Decode one selected row: its columns, its extras after them, and its parent value last. */
    decode(
        values: readonly unknown[],
        join: Join | undefined,
        dialect: Dialect,
        cipher: ColumnCipher | undefined,
    ): Read {
        // decode the columns in selection order, decrypting sensitive values
        const columns: Record<string, ColumnValue> = {};
        let index = 0;
        for (const [name, column] of this.#columns) {
            columns[name] = decodeColumn(column.definition, values[index], dialect, cipher);
            index += 1;
        }

        // reuse the columns object directly when no extras or includes extend it
        const row: Record<string, unknown> =
            this.#extras.length === 0 && !this.#hasIncludes ? columns : { ...columns };
        for (const [name, value] of this.#extras) {
            row[name] = decodeValue(value, values[index], dialect, cipher);
            index += 1;
        }

        // name the parent value after the fields
        const parent = join?.parent(values[index], dialect);

        return { columns, row, parent };
    }
}

/** How a level's rows join their parents: the joined rows and each row's parent. */
class Join {
    /** Join a batch of parents' rows, as SQL after the level's table. */
    readonly from: (values: readonly Comparable[]) => SQL;
    /** The expression with each row's parent. */
    readonly selected: SQL;
    /** The column whose type decodes a parent value. */
    readonly column: Column;
    /** Select the rows of a batch of parents. */
    readonly filter: (values: readonly Comparable[]) => SQL;

    /** Join a level's rows to a batch of parents by an expression of a column's type. */
    constructor(
        from: (values: readonly Comparable[]) => SQL,
        selected: SQL,
        column: Column,
        filter: (values: readonly Comparable[]) => SQL,
    ) {
        // keep the join, the parent expression and its type
        this.from = from;
        this.selected = selected;
        this.column = column;
        this.filter = filter;
    }

    /** Join a level's rows to their parents along a path. */
    static of(table: Table, path: Path): Join {
        // name the parent by the row's key column
        const definition = table[TABLE];
        if (path.kind === "key") {
            const column = definition.column(path.column);

            return new Join(
                () => sql``,
                sql`${column}`,
                column,
                (values) => Condition.render({ [path.column]: { in: values } }, table),
            );
        }
        // find the parent by the junction rows referencing the row
        else if (path.kind === "junction") {
            const through = path.table[TABLE];
            const from = sql` INNER JOIN ${path.table} ON ${through.column(path.to.column)} = ${definition.column(path.to.key)}`;
            const column = through.column(path.from.column);

            return new Join(
                () => from,
                sql`${column}`,
                column,
                (values) => Condition.render({ [path.from.column]: { in: values } }, path.table),
            );
        }
        // find the parent by walking the tree's parent column from the batch's parents
        else {
            return Join.#tree(table, path);
        }
    }

    /** Join a level's rows to their tree parents by a recursive walk. */
    static #tree(table: Table, path: TreePath): Join {
        // name the tree's columns, its pairs of ancestor and descendant, and the path's rows
        const definition = table[TABLE];
        const tree = treeOf(table);
        const name = (property: string) =>
            sql.identifier(definition.column(property).definition.name);
        const [id, scope, parent] = [name(tree.id), name(tree.scope), name(tree.parent)];
        const pairs = sql.identifier("tree");
        const node = sql.identifier("node");
        const rows = sql.identifier(path.kind);

        // pair each node with its ancestors, walking down from the parents or up from the children
        const isDown = path.kind === "descendants";
        const walk = (values: readonly Comparable[]) =>
            isDown
                ? sql`SELECT ${scope} AS scope, ${parent} AS ancestor, ${id} AS descendant FROM ${table} WHERE ${parent} IN (${listed(values)})
                    UNION SELECT ${pairs}.scope, ${pairs}.ancestor, ${node}.${id} FROM ${pairs} INNER JOIN ${table} AS ${node}
                    ON ${node}.${scope} = ${pairs}.scope AND ${node}.${parent} = ${pairs}.descendant`
                : sql`SELECT ${scope} AS scope, ${parent} AS ancestor, ${id} AS descendant FROM ${table} WHERE ${id} IN (${listed(values)}) AND ${parent} IS NOT NULL
                    UNION SELECT ${pairs}.scope, ${node}.${parent}, ${pairs}.descendant FROM ${pairs} INNER JOIN ${table} AS ${node}
                    ON ${node}.${scope} = ${pairs}.scope AND ${node}.${id} = ${pairs}.ancestor WHERE ${node}.${parent} IS NOT NULL`;

        // join each row to the parent it relates to: its ancestor below, its descendant above
        const [own, other] = isDown ? ["descendant", "ancestor"] : ["ancestor", "descendant"];
        const from = (values: readonly Comparable[]) =>
            sql` INNER JOIN (WITH RECURSIVE ${pairs}(scope, ancestor, descendant) AS (${walk(values)}) SELECT scope, ancestor, descendant FROM ${pairs}) AS ${rows}
            ON ${rows}.${sql.identifier(own)} = ${definition.column(tree.id)} AND ${rows}.scope = ${definition.column(tree.scope)}`;
        const selected = sql`${rows}.${sql.identifier(other)}`;

        return new Join(
            from,
            selected,
            definition.column(tree.id),
            (values) => sql`${selected} IN (${listed(values)})`,
        );
    }

    /** Read the parent name of a selected driver value. */
    parent(value: unknown, dialect: Dialect): string {
        const definition = this.column.definition;

        return nameOf(definition.toJson(definition.decode(value, dialect)));
    }
}

/** Read one level's rows, for some parent rows below a root, and their included relations. */
async function read(
    connection: DatabaseConnection,
    relations: Relations,
    table: Table,
    options: FindOptions,
    link?: Link,
): Promise<Read[]> {
    // require a positive whole limit, and read nothing for no parents
    const { limit } = options;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `query limit ${limit} is invalid: must be a positive integer`,
        );
    } else if (link?.values.size === 0) {
        return [];
    }

    // read the level's rows
    const level = new Level(relations, table, options);
    const reads = await level.select(connection, link);

    // include each named relation's rows
    for (const [name, selected] of FindOptions.includes(options)) {
        await include(connection, relations, table, reads, name, selected);
    }

    // project the selected columns, every extra and every include
    return reads.map((entry) => ({
        ...entry,
        row: project(entry.row, table, options.columns),
    }));
}

/** Set a relation's rows on each read row: a one relation's row or null, or many rows. */
async function include(
    connection: DatabaseConnection,
    relations: Relations,
    table: Table,
    reads: readonly Read[],
    name: string,
    options: FindOptions,
): Promise<void> {
    // read the related rows of every distinct parent value at once
    const relation = relations.get(table, name);
    const parent = parentOf(table, relation.on);
    const values = new Map<string, Comparable>();
    for (const entry of reads) {
        const value = parentValue(parent, entry);
        if (value !== undefined) {
            values.set(nameOf(value), value);
        }
    }
    const link = { path: relation.on, values };
    const included = await read(
        connection,
        relations,
        relation.table,
        related(relation, options),
        link,
    );

    // set each row's related rows by its parent value
    const grouped = Map.groupBy(included, (entry) => entry.parent);
    for (const entry of reads) {
        const value = parentValue(parent, entry);
        const found = value === undefined ? undefined : grouped.get(nameOf(value));
        const rows = (found ?? []).map((child) => child.row);
        entry.row[name] = relation.cardinality === "one" ? (rows[0] ?? null) : rows;
    }
}

/** Read a relation's rows by a nested read's options, meeting the relation's condition too. */
function related(relation: Relation, options: FindOptions): FindOptions {
    // project the read's condition
    if (relation.where === undefined) {
        return options;
    }
    // take the relation's condition
    else if (options.where === undefined) {
        return { ...options, where: relation.where };
    }
    // meet both conditions
    else {
        return { ...options, where: { AND: [relation.where, options.where] } };
    }
}

/** Read the column of a level's rows that a path joins their related rows on. */
function parentOf(table: Table, path: Path): Parent {
    // read the key path's parent column
    let name: string;
    if (path.kind === "key") {
        name = path.parent;
    }
    // read the column the junction rows name
    else if (path.kind === "junction") {
        name = path.from.key;
    }
    // read the tree's identifier column
    else {
        name = treeOf(table).id;
    }

    return { name, column: table[TABLE].column(name) };
}

/** Read a row's value of its parent column in JSON form, absent for a row without one. */
function parentValue(parent: Parent, entry: Read): Comparable | undefined {
    const value = entry.columns[parent.name];
    if (value === null || value === undefined) {
        return undefined;
    }

    return Comparable.parse(parent.column.definition.toJson(value));
}

/** Read a table's tree, failing for a table without one. */
function treeOf(table: Table) {
    const tree = table[TABLE].tree;
    if (tree === undefined) {
        throw DatabaseError.of("QUERY_INVALID", `'${table[TABLE].name}' is invalid: missing tree`);
    }

    return tree;
}

/** Project a row's selected columns, with everything beyond the table's columns. */
function project(
    row: Record<string, unknown>,
    table: Table,
    selection: Readonly<Record<string, boolean | undefined>> | undefined,
): Record<string, unknown> {
    // project every column without a selection
    if (selection === undefined) {
        return row;
    }

    // project the columns set true, or all but those set false
    const columns = table[TABLE].columns;
    const isPicked = Object.values(selection).includes(true);
    const isRetained = (name: string) =>
        !Object.hasOwn(columns, name) ||
        (isPicked ? selection[name] === true : selection[name] !== false);

    return Object.fromEntries(Object.entries(row).filter(([name]) => isRetained(name)));
}

/** Name a value in JSON form, as parents and their rows match. */
function nameOf(json: unknown): string {
    return JSON.stringify(json);
}

/** Split values into runs of at most a size. */
function batches<Value>(values: readonly Value[], size: number): Value[][] {
    return Array.from({ length: Math.ceil(values.length / size) }, (_, index) =>
        values.slice(index * size, (index + 1) * size),
    );
}

/** List some values as bound parameters for an IN list. */
function listed(values: readonly Comparable[]): SQL {
    return sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
    );
}
