import { blobTable } from "../blob/table.ts";
import {
    Alias,
    type DriverStatement,
    fill,
    isSQLWrapper,
    Parameter,
    Placeholder,
    render,
    SQL,
    sql,
    type SQLWrapper,
} from "../sql/index.ts";
import type { DatabaseDriver } from "../database/driver.ts";
import { quote } from "../dialect/quote.ts";
import { Column, type ColumnValue } from "../table/column.ts";
import { type Insert, TABLE, type Table } from "../table/table.ts";
import { Projection, type SelectionResult } from "./selection.ts";
import { DatabaseError } from "../error/error.ts";
import { LOG_WINDOW_MILLISECONDS, REPLICA_COLUMN } from "../log/schema.ts";
import { columnDigests } from "./statement.ts";
import { PreparedQuery } from "./prepared.ts";
import { present } from "@destack/schema";

/** The values of an insert or update: values, fragments or placeholders, undefined as default. */
export type InsertValue<Definition extends Table> = {
    [Property in keyof Insert<Definition>]:
        | Insert<Definition>[Property]
        | SQL
        | Placeholder
        | undefined;
};

/** The values one inserted record or one update writes, by property. */
type WriteRecord = Readonly<Record<string, ColumnValue | SQL | Placeholder | undefined>>;

/** The fields a mutation returns. */
export interface ReturningSelection {
    /** A changed column or expression. */
    readonly [property: string]: Column | SQL | Alias;
}

/** How an insert treats rows that conflict with a unique key. */
type Conflict<Definition extends Table> =
    | {
          /** Skip the conflicting rows. */
          readonly action: "nothing";
          /** The unique key, any key when absent. */
          readonly target: readonly Column[] | undefined;
          /** The predicate of a partial unique key. */
          readonly targetWhere: SQLWrapper | undefined;
      }
    | {
          /** Update the conflicting rows. */
          readonly action: "update";
          /** The unique key. */
          readonly target: readonly Column[];
          /** The predicate of a partial unique key. */
          readonly targetWhere: SQLWrapper | undefined;
          /** The predicate restricting which conflicting rows update. */
          readonly setWhere: SQLWrapper | undefined;
          /** The values written to conflicting rows. */
          readonly set: Partial<InsertValue<Definition>>;
      };

/** What a mutation writes, to which rows, and what it returns. */
interface MutationState<Definition extends Table, Result> {
    /** The driver running the mutation. */
    readonly driver: DatabaseDriver;
    /** The changed table. */
    readonly table: Definition;
    /** The SQL operation. */
    readonly operation: "insert" | "update" | "delete";
    /** The inserted records by property. */
    readonly records: readonly WriteRecord[];
    /** The updated values by property. */
    readonly changes: WriteRecord;
    /** The changed rows of an update or deletion. */
    readonly where: SQLWrapper | undefined;
    /** The insert's conflict handling. */
    readonly conflict: Conflict<Definition> | undefined;
    /** The returned fields, absent to return nothing. */
    readonly returning: ReturningSelection | undefined;
    /** Run the rendered mutation's statements in order and read their result. */
    readonly finish: (
        driver: DatabaseDriver,
        statements: readonly DriverStatement[],
    ) => Promise<Result>;
}

/** A typed insertion, update or deletion, a new mutation for each step, awaited for its result. */
export class MutationQuery<
    Definition extends Table,
    Result = void,
    Operation extends "insert" | "update" | "delete" = "insert" | "update" | "delete",
> implements PromiseLike<Result> {
    /** The inferred types. */
    declare readonly _: { readonly result: Result; readonly operation: Operation };
    /** What the mutation writes, to which rows, and what it returns. */
    readonly state: MutationState<Definition, Result>;

    /** Create the mutation. */
    constructor(state: MutationState<Definition, Result>) {
        this.state = state;
    }

    /** Start a mutation of a table. */
    static of<Definition extends Table, Operation extends "insert" | "update" | "delete">(
        driver: DatabaseDriver,
        table: Definition,
        operation: Operation,
    ): MutationQuery<Definition, void, Operation> {
        return new MutationQuery({
            driver,
            table,
            operation,
            records: [],
            changes: {},
            where: undefined,
            conflict: undefined,
            returning: undefined,
            finish: async (session, statements) => {
                for (const statement of statements) {
                    await session.execute(statement);
                }
            },
        });
    }

    /** Supply records for insertion. */
    values(
        this: MutationQuery<Definition, Result, "insert">,
        values: InsertValue<Definition> | readonly InsertValue<Definition>[],
    ): MutationQuery<Definition, Result, "insert"> {
        // refuse a record storing part of a composite value
        const records: readonly WriteRecord[] = Array.isArray(values) ? values : [values];
        for (const record of records) {
            this.state.table[TABLE].requireStored(record);
        }

        return new MutationQuery({ ...this.state, records });
    }

    /** Supply properties for an update. */
    set(
        this: MutationQuery<Definition, Result, "update">,
        values: Partial<InsertValue<Definition>>,
    ): MutationQuery<Definition, Result, "update"> {
        return new MutationQuery({ ...this.state, changes: values });
    }

    /** Filter the changed rows of an update or deletion. */
    where(
        this: MutationQuery<Definition, Result, Operation> &
            (Operation extends "insert" ? never : unknown),
        predicate: SQLWrapper | undefined,
    ): MutationQuery<Definition, Result, Operation> {
        return new MutationQuery({ ...this.state, where: predicate });
    }

    /** Skip inserts that conflict with a unique key. */
    onConflictDoNothing(
        this: MutationQuery<Definition, Result, "insert">,
        options: { readonly target?: Column | readonly Column[]; readonly where?: SQLWrapper } = {},
    ): MutationQuery<Definition, Result, "insert"> {
        const target = options.target === undefined ? undefined : columns(options.target);

        return new MutationQuery({
            ...this.state,
            conflict: { action: "nothing", target, targetWhere: options.where },
        });
    }

    /** Update the rows an insert conflicts with on a unique key. */
    onConflictDoUpdate(
        this: MutationQuery<Definition, Result, "insert">,
        options: {
            readonly target: Column | readonly Column[];
            readonly set: Partial<InsertValue<Definition>>;
            readonly targetWhere?: SQLWrapper;
            readonly setWhere?: SQLWrapper;
        },
    ): MutationQuery<Definition, Result, "insert"> {
        return new MutationQuery({
            ...this.state,
            conflict: {
                action: "update",
                target: columns(options.target),
                targetWhere: options.targetWhere,
                setWhere: options.setWhere,
                set: options.set,
            },
        });
    }

    /** Return the changed records, or selected fields of them. */
    returning<Fields extends ReturningSelection = Definition[typeof TABLE]["columns"]>(
        fields?: Fields,
    ): MutationQuery<Definition, SelectionResult<Fields>[], Operation> {
        const returned = fields ?? this.state.table[TABLE].columns;

        return new MutationQuery({
            ...this.state,
            returning: returned,
            finish: async (driver, statements) => {
                // read each statement's returned rows in order and decode them through the returned fields
                const rows: unknown[][] = [];
                for (const statement of statements) {
                    const read = await driver.write(
                        (session) => session.values(statement.text, statement.parameters),
                        statement,
                        (written) => written.length,
                    );
                    rows.push(...read);
                }
                const projection = new Projection(unqualified(returned));

                return projection.decode<SelectionResult<Fields>>(
                    rows,
                    driver.dialect,
                    new Set(),
                    driver.state.cipher,
                );
            },
        });
    }

    /** Run the mutation, returning the changed rows when asked. */
    async execute(): Promise<Result> {
        // render the mutation
        const state = this.state;
        const { driver } = state;
        const rendered = (statement: SQL) => fill(render(statement, driver.dialect, driver.state));

        // send the retirement of the blobs the changed rows let go right before the mutation
        const retirement = this.#retirement();
        const retired = retirement === undefined ? undefined : driver.execute(rendered(retirement));
        const [, result] = await Promise.all([
            retired,
            state.finish(driver, this.#statements(rendered)),
        ]);

        return result;
    }

    /** Render the mutation's statements, an insert's rows split to bind within the limit. */
    #statements(rendered: (statement: SQL) => DriverStatement): DriverStatement[] {
        // bind an insert of plain values to its shape's statement, rendered once
        const prepared = this.#prepared();
        if (prepared !== undefined) {
            return [prepared];
        }

        // render other mutations and short inserts whole
        const { driver, records, table } = this.state;
        if (this.state.operation !== "insert" || records.length < 2) {
            return [rendered(this.#sql(records))];
        }

        // render every row at once when the statement binds within the limit
        const whole = rendered(this.#sql(records));
        const { variables } = driver.session.limits;
        if (whole.parameters.length <= variables) {
            return [whole];
        }

        // count the values one row binds and the ones the statement binds once, as rendered
        const one = rendered(this.#sql(records.slice(0, 1))).parameters.length;
        const two = rendered(this.#sql(records.slice(0, 2))).parameters.length;
        const perRow = Math.max(two - one, 1);
        const rows = Math.max(Math.floor((variables - (one - perRow)) / perRow), 1);

        // split the rows, which only a transaction keeps one write
        if (driver.transaction === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `insert of ${records.length} rows into '${table[TABLE].name}' is invalid: binds past '${driver.session.limits.variables}' values, so it runs in a transaction`,
            );
        }
        const statements: DriverStatement[] = [];
        for (let start = 0; start < records.length; start += rows) {
            statements.push(rendered(this.#sql(records.slice(start, start + rows))));
        }

        return statements;
    }

    /** Bind an insert or upsert of plain values to its shape's statement, else none. */
    #prepared(): DriverStatement | undefined {
        // take only inserts of plain values into columns, with conditions binding no values, returning columns
        const { driver, records, table, conflict, returning } = this.state;
        if (this.state.operation !== "insert" || records.length === 0) {
            return undefined;
        }
        const declared = table[TABLE].columns;
        for (const record of records) {
            for (const [property, value] of Object.entries(record)) {
                if (!Object.hasOwn(declared, property) || !isPlain(value)) {
                    return undefined;
                }
            }
        }
        const set: WriteRecord = conflict?.action === "update" ? conflict.set : {};
        const setWhere = conflict?.action === "update" ? conflict.setWhere : undefined;
        const { dialect } = driver;
        const { preparedQueries } = driver.state;
        const keyOf = (fragment: SQLWrapper) => preparedQueries.fragment(fragment, dialect);
        if (
            (conflict?.targetWhere !== undefined && keyOf(conflict.targetWhere) === undefined) ||
            (setWhere !== undefined && keyOf(setWhere) === undefined)
        ) {
            return undefined;
        }
        for (const [property, value] of Object.entries(set)) {
            if (
                !Object.hasOwn(declared, property) ||
                value instanceof Placeholder ||
                (isSQLWrapper(value) && keyOf(value) === undefined)
            ) {
                return undefined;
            }
        }
        const returned = Object.entries(returning ?? {});
        if (
            !returned.every(
                ([, field]) =>
                    Column.is(field) && !field.isAliased && field.table === table[TABLE].sqlName,
            )
        ) {
            return undefined;
        }

        // key the shape by each record's written columns, the conflict's text and the returned columns
        const written = table[TABLE].entries
            .filter(
                ([property, column]) =>
                    column.definition.generated === undefined &&
                    records.some((record) => record[property] !== undefined),
            )
            .map(([property]) => property);
        const masks = records.map((record) =>
            written.map((property) => (record[property] === undefined ? "0" : "1")).join(""),
        );
        const assigned = Object.entries(set)
            .filter(([, value]) => value !== undefined)
            .map(([property, value]) =>
                isSQLWrapper(value) ? `${property}=${String(keyOf(value))}` : property,
            );
        const conditions = [conflict?.targetWhere, setWhere].map((fragment) =>
            fragment === undefined ? "" : String(keyOf(fragment)),
        );
        const target = conflict?.target?.map((column) => column.definition.name).join(",") ?? "";
        const fields = returned.map(
            ([property, field]) => `${property}:${Column.is(field) ? field.definition.name : ""}`,
        );
        const shape = [
            "insert",
            driver.writer,
            written.join(","),
            masks.join(" "),
            conflict?.action ?? "none",
            target,
            assigned.join(","),
            ...conditions,
            fields.join(","),
        ].join(" | ");

        // refuse a statement binding past the limit, which the split path writes
        const values = [
            ...records.flatMap((record) =>
                written.flatMap((property) =>
                    record[property] === undefined ? [] : [{ property, value: record[property] }],
                ),
            ),
            ...Object.entries(set).flatMap(([property, value]) =>
                value === undefined || isSQLWrapper(value) ? [] : [{ property, value }],
            ),
        ];
        // skip caching giant multi-row batches, which allocate megabytes of placeholders and VDBE bytecode
        if (values.length > Math.min(256, driver.session.limits.variables)) {
            return undefined;
        }

        // render the shape's statement once, a placeholder standing in for each value
        const prepared = preparedQueries.take(table, shape, () => {
            // stand a placeholder in for each written and set value, noting its column
            const slots: Column[] = [];
            const slot = (property: string) => {
                slots.push(present(declared[property], `column '${property}'`));

                return sql.placeholder(`s${String(slots.length - 1)}`);
            };
            const slottedRecords = records.map((record) =>
                Object.fromEntries(
                    written.map((property) => [
                        property,
                        record[property] === undefined ? undefined : slot(property),
                    ]),
                ),
            );
            const slottedSet = Object.fromEntries(
                Object.entries(set).map(([property, value]) => [
                    property,
                    value === undefined || isSQLWrapper(value) ? value : slot(property),
                ]),
            );

            // render the insert, its conflict's assignments taking the set placeholders
            const statement = this.#sql(slottedRecords, slottedSet);

            return new PreparedQuery(
                render(statement, dialect, driver.state),
                new Projection({}),
                slots,
            );
        });

        // bind each typed value through its column
        return prepared.bindValues(
            values.map(({ value }) => value),
            dialect,
            driver.state.cipher,
        );
    }

    /** Run the mutation and return the first changed row. */
    async get<Row>(this: MutationQuery<Definition, Row[], Operation>): Promise<Row | undefined> {
        const [row] = await this.execute();

        return row;
    }

    /** Await the result. */
    then<Fulfilled = Result, Rejected = never>(
        fulfilled?: ((value: Result) => Fulfilled | PromiseLike<Fulfilled>) | null,
        rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
    ): PromiseLike<Fulfilled | Rejected> {
        return this.execute().then(fulfilled, rejected);
    }

    /** Write the retirement of the blobs the matched rows reference. */
    #retirement(): SQL | undefined {
        // retire every blob column of deleted rows, and the written or conditioned ones of updated rows
        const { driver, table, operation, changes, where } = this.state;
        const retired = table[TABLE].entries.flatMap(([property, column]) => {
            const options = column.definition.blob;
            const isRetired =
                options !== undefined &&
                (operation === "delete" ||
                    (operation === "update" &&
                        (Object.hasOwn(changes, property) ||
                            (options.onDelete !== "cascade" && options.while !== undefined))));

            return isRetired ? [column] : [];
        });
        if (retired.length === 0) {
            return undefined;
        }
        if (driver.transaction === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `'${operation}' of '${table[TABLE].name}' is invalid: lets blobs go, so it runs in a transaction`,
            );
        }

        // select the digests each column references in the matched rows
        const filter = where === undefined ? sql.empty() : sql`AND (${where})`;
        const selects = retired.map((column) => {
            const { digest, from } = columnDigests(column);

            return sql`SELECT ${digest} AS digest FROM ${table}${from}
                WHERE ${column} IS NOT NULL AND ${digest} IS NOT NULL ${filter}`;
        });

        // lease those undo can restore for as long as the table's log keeps the row as it was
        const digest = sql.identifier("digest");
        const retiring = selects.map((select) => sql`${digest} IN (${select})`);
        const restored = retiring.filter((_, index) => {
            const options = retired[index]?.definition.blob;

            return options?.onDelete !== "cascade" && options?.path !== undefined;
        });
        const { retention } = table[TABLE];
        const until =
            retention === "history"
                ? Number.MAX_SAFE_INTEGER
                : driver.state.clock.now() + LOG_WINDOW_MILLISECONDS;
        const leased = sql.identifier("leased_until");
        const leasing =
            restored.length === 0 || retention === "none"
                ? sql.empty()
                : sql`, ${leased} = CASE WHEN ${leased} < ${until} AND (${sql.join(restored, sql` OR `)})
                    THEN ${until} ELSE ${leased} END`;

        // retire them, a membership test per column, as Durable Object SQLite joins five compound terms at most
        return sql`UPDATE ${blobTable} SET ${sql.identifier("is_retired")} = ${true}, ${sql.identifier("collect_at")} = ${0}${leasing}
            WHERE ${sql.join(retiring, sql` OR `)}`;
    }

    /** Write the mutation as SQL. */
    #sql(records: readonly WriteRecord[], set?: WriteRecord): SQL {
        // write the statement in clauses
        const state = this.state;
        const table = state.table;
        const clauses: SQL[] = [];

        // insert every written column of the records, with defaults for the rest, refusing properties of no column
        if (state.operation === "insert") {
            clauses.push(insertSQL(table, records, state.driver));
        }
        // update the matching rows
        else if (state.operation === "update") {
            clauses.push(sql`UPDATE ${table} SET ${assignments(table, state.changes)}`);
        }
        // delete the matching rows
        else {
            clauses.push(sql`DELETE FROM ${table}`);
        }
        if (state.where !== undefined) {
            clauses.push(sql` WHERE ${state.where}`);
        }

        // skip or update conflicting rows
        if (state.conflict !== undefined) {
            clauses.push(conflictSQL(table, state.conflict, state.driver, set));
        }

        // return the changed rows' fields
        if (state.returning !== undefined) {
            clauses.push(sql` RETURNING ${new Projection(unqualified(state.returning)).sql()}`);
        }

        return sql.join(clauses);
    }
}

/** Write an insert of every column some record sets. */
function insertSQL(table: Table, records: readonly WriteRecord[], driver: DatabaseDriver): SQL {
    // require records of known columns
    if (records.length === 0) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `insert into '${table[TABLE].name}' is invalid: missing records`,
        );
    }
    for (const property of new Set(records.flatMap((record) => Object.keys(record)))) {
        if (!Object.hasOwn(table[TABLE].columns, property)) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `column '${property}' is invalid: unknown to '${table[TABLE].name}'`,
            );
        }
    }

    // write the columns some record sets
    const written = table[TABLE].entries.filter(
        ([property, column]) =>
            column.definition.generated === undefined &&
            records.some((record) => record[property] !== undefined),
    );

    // mark a replica's rows in a table that also stores the home's
    const isMarked =
        driver.writer === "replica" && driver.state.replicated.has(table[TABLE].sqlName);
    const names = [
        ...written.map(([, column]) => sql.identifier(column.definition.name)),
        ...(isMarked ? [sql.identifier(REPLICA_COLUMN)] : []),
    ];
    const rows = records.map(
        (record) =>
            sql`(${sql.join(
                [
                    ...written.map(([property, column]) => valueOf(column, record[property])),
                    ...(isMarked ? [sql.raw("1")] : []),
                ],
                sql.raw(", "),
            )})`,
    );

    return sql`INSERT INTO ${table} (${sql.join(names, sql.raw(", "))}) VALUES ${sql.join(rows, sql.raw(", "))}`;
}

/** Write an insert's clause skipping or updating the rows that conflict with a unique key. */
function conflictSQL<Definition extends Table>(
    table: Table,
    conflict: Conflict<Definition>,
    driver: DatabaseDriver,
    set: WriteRecord = conflict.action === "update" ? conflict.set : {},
): SQL {
    // target the unique key, a replicated table's among its home rows as its index covers them
    const covered =
        conflict.target === undefined ? undefined : homeRows(table, conflict.target, driver);
    const targetWhere =
        covered === undefined
            ? conflict.targetWhere
            : conflict.targetWhere === undefined
              ? covered
              : sql`(${conflict.targetWhere}) AND ${covered}`;
    const target =
        conflict.target === undefined
            ? sql.empty()
            : sql` (${sql.join(
                  conflict.target.map((column) => sql.identifier(column.definition.name)),
                  sql.raw(", "),
              )})${targetWhere === undefined ? sql.empty() : sql` WHERE ${targetWhere}`}`;

    return conflict.action === "nothing"
        ? sql` ON CONFLICT${target} DO NOTHING`
        : sql` ON CONFLICT${target} DO UPDATE SET ${assignments(table, set)}${
              conflict.setWhere === undefined ? sql.empty() : sql` WHERE ${conflict.setWhere}`
          }`;
}

/** Write the home rows' predicate of a replicated table's unique key, none for other keys. */
function homeRows(
    table: Table,
    target: readonly Column[],
    driver: DatabaseDriver,
): SQL | undefined {
    // leave tables without replicas and the primary key, which covers every row
    const definition = table[TABLE];
    const key = definition.key.map((property) => definition.column(property).definition.name);
    const isKey =
        target.length === key.length &&
        target.every((column, index) => column.definition.name === key[index]);
    if (!driver.state.replicated.has(definition.sqlName) || isKey) {
        return undefined;
    }

    // refuse a replica's write by a unique key, which covers only the home's rows
    if (driver.writer === "replica") {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `conflict target of '${definition.name}' is invalid: a replica must write by primary key`,
        );
    }

    return sql.raw(`${quote(REPLICA_COLUMN)} = 0`);
}

/** Write `column = value` for each set property. */
function assignments(table: Table, changes: WriteRecord): SQL {
    const set = Object.entries(changes).flatMap(([property, value]) => {
        const column = table[TABLE].columns[property];
        if (column === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `column '${property}' is invalid: unknown to '${table[TABLE].name}'`,
            );
        }

        return value === undefined
            ? []
            : [sql`${sql.identifier(column.definition.name)} = ${valueOf(column, value)}`];
    });
    if (set.length === 0) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `update of '${table[TABLE].name}' is invalid: missing columns`,
        );
    }

    return sql.join(set, sql.raw(", "));
}

/** Write a value: fragments and placeholders as is, missing as default, others bound. */
function valueOf(column: Column, value: unknown): SQLWrapper {
    // leave fragments and placeholders as they are
    if (isSQLWrapper(value)) {
        return value;
    } else if (value instanceof Placeholder) {
        return new SQL([value]);
    }

    // bind a typed value through its column
    if (value !== undefined && value !== null) {
        return new SQL([new Parameter(value, column)]);
    }

    // default a value an insert leaves out, and bind null
    const fallback = column.definition.default;
    if (value !== undefined || fallback === undefined) {
        return new SQL([new Parameter(null, column)]);
    }

    return fallback instanceof SQL ? fallback : new SQL([new Parameter(fallback, column)]);
}

/** Report whether a written value is a plain value: no SQL fragment or placeholder. */
function isPlain(value: unknown): boolean {
    return !isSQLWrapper(value) && !(value instanceof Placeholder);
}

/** Write returned columns without their table, as SQLite's RETURNING requires. */
function unqualified(fields: ReturningSelection): ReturningSelection {
    return Object.fromEntries(
        Object.entries(fields).map(([property, field]) => [
            property,
            field instanceof Column
                ? sql.identifier(field.definition.name).mapWith(field.definition)
                : field,
        ]),
    );
}

/** Read a conflict key as a list. */
function columns(target: Column | readonly Column[]): readonly Column[] {
    return target instanceof Column ? [target] : target;
}
