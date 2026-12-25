import { combine, sql, type SQL, type SQLWrapper } from "../sql/index.ts";
import { present, schema } from "@destack/schema";
import { Column, type ColumnKind, type ColumnValue } from "../table/column.ts";
import type { Row } from "../table/row.ts";
import { TABLE, type Table } from "../table/table.ts";
import { Key } from "./key.ts";
import { Expression } from "../expression/expression.ts";
import { JsonKey, type JsonKeyOf } from "./json.ts";
import type { Namespace } from "./namespace.ts";
import { DatabaseError } from "../error/error.ts";

/** The column kinds ordering alike in SQLite, PostgreSQL and memory, by their order type. */
const ORDERED_KINDS: ReadonlyMap<ColumnKind, "text" | "number" | "boolean"> = new Map([
    ["text", "text"],
    ["integer", "number"],
    ["real", "number"],
    ["boolean", "boolean"],
    ["bigint", "number"],
]);

/** The most keys one order and each of its keyset cursors have, where orders use one to four. */
const ORDER_KEYS = 16;

/** The direction a field sorts in, missing values lowest either way. */
export const Direction = schema.enum(["asc", "desc"]);
/** The direction a field sorts in, missing values lowest either way. */
export type Direction = schema.Infer<typeof Direction>;

/** How rows sort: each field's direction, in priority order. */
export type OrderBy<Read = Row> = string extends keyof Read
    ? { readonly [Field in string]?: Direction }
    : { readonly [Name in keyof Read]?: Direction } & {
          readonly [Name in JsonKeyOf<Read>]: Direction;
      };

/** How rows sort, as callers write it. */
export const OrderBy = {
    /** The schema of an order. */
    schema: schema.record(schema.string().min(1), Direction),
};

/** One key of an order. */
export interface OrderKey {
    /** The column's property. */
    readonly column: string;
    /** The direction, missing values lowest either way. */
    readonly direction: Direction;
}

/** How rows sort: missing values lowest, text by UTF-8 bytes. */
export type Order = readonly OrderKey[];

/** How rows sort: missing values lowest, text by UTF-8 bytes. */
export const Order = {
    /** Resolve an order callers write into its keys, in priority order. */
    of<Read>(orderBy: OrderBy<Read>): Order {
        return Object.entries(OrderBy.schema.parse(orderBy)).map(([column, direction]) => ({
            column,
            direction,
        }));
    },

    /** Require a bounded order of distinct orderable keys. */
    require(order: Order, table: Table, namespace: Namespace = { extras: {} }): void {
        // bound the order
        const columns = new Set(order.map((key) => key.column));
        if (order.length > ORDER_KEYS || columns.size < order.length) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `order is invalid: has more than ${ORDER_KEYS} keys, or one column twice`,
            );
        }

        // require orderable columns, keys of JSON columns or computed values
        for (const key of order) {
            Order.expression(table, key.column, namespace);
        }
    },

    /** Read an orderable column. */
    column(table: Table, name: string): Column {
        const found = table[TABLE].columns[name];
        if (found === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `column '${name}' is invalid: unknown to '${table[TABLE].name}'`,
            );
        } else if (!ORDERED_KINDS.has(found.definition.kind)) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `'${table[TABLE].name}.${name}' is invalid: a ${found.definition.kind} column`,
            );
        }

        return found;
    },

    /** Read the values a comparable column orders as, refusing any other column. */
    ordering(table: Table, name: string): "text" | "number" | "boolean" {
        const { kind } = Order.column(table, name).definition;

        return present(ORDERED_KINDS.get(kind), `the ordering of ${kind} columns`);
    },

    /** Complete an order with the primary key. */
    complete(order: Order, table: Table): Order {
        const keys = table[TABLE].key.filter((name) => !order.some((key) => key.column === name));

        return [...order, ...keys.map((name) => ({ column: name, direction: "asc" as const }))];
    },

    /** Render an order as ORDER BY expressions. */
    render(order: Order, table: Table, namespace: Namespace = { extras: {} }): SQL[] {
        return order.map((key) =>
            Order.directed(Order.sortKey(table, key, namespace), key.direction),
        );
    },

    /** Sort by an expression with nulls lowest, as an index on it does. */
    directed(expression: SQLWrapper, direction: OrderKey["direction"]): SQL {
        // leave the nulls out for a column without any, as PostgreSQL matches the clause to its index
        const isRequired = Column.is(expression) && !expression.definition.nullable;
        if (direction === "asc") {
            return isRequired ? sql`${expression} ASC` : sql`${expression} ASC NULLS FIRST`;
        } else {
            return isRequired ? sql`${expression} DESC` : sql`${expression} DESC NULLS LAST`;
        }
    },

    /** Select the rows after a row in an order. */
    after(order: Order, table: Table, row: Row, namespace: Namespace = { extras: {} }): SQL {
        // match the leading keys and follow on the next
        const alternatives = order.map((key, position) =>
            combine(
                [
                    ...order
                        .slice(0, position)
                        .map((leading) => equal(table, leading, row, namespace)),
                    follow(table, key, row, namespace),
                ],
                "AND",
            ),
        );

        return alternatives.length === 0 ? sql`false` : combine(alternatives, "OR");
    },

    /** Compare two rows of a table by an order, enum columns in their declared order. */
    compare(order: Order, table: Table, left: Row, right: Row): number {
        return compareAcross(order, table, left, table, right);
    },

    /** Build a reusable row comparator for an order and table, resolving keys and enums once. */
    comparator(order: Order, table: Table): (left: Row, right: Row) => number {
        // resolve each sort key once
        const keys = order.map((key) => {
            // read the key's JSON split, enum ranks and direction sign
            const split = JsonKey.split(key.column);
            const values = enumValues(table, key.column);
            const ranks =
                values === undefined
                    ? undefined
                    : new Map(values.map((value, index) => [value, index]));
            const sign = key.direction === "asc" ? 1 : -1;

            return { column: key.column, split, ranks, sign };
        });

        return (left, right) => {
            for (const key of keys) {
                // read each value directly when plain, else through its JSON key
                const leftRaw =
                    key.split === undefined ? left[key.column] : JsonKey.read(left, key.column);
                const rightRaw =
                    key.split === undefined ? right[key.column] : JsonKey.read(right, key.column);

                // map enum strings to declared ranks when the column is an enum
                const leftValue =
                    key.ranks !== undefined && typeof leftRaw === "string"
                        ? (key.ranks.get(leftRaw) ?? leftRaw)
                        : leftRaw;
                const rightValue =
                    key.ranks !== undefined && typeof rightRaw === "string"
                        ? (key.ranks.get(rightRaw) ?? rightRaw)
                        : rightRaw;
                const compared = Order.missingFirst(leftValue, rightValue);
                if (compared !== 0) {
                    return key.sign * compared;
                }
            }

            return 0;
        };
    },

    /** Merge ordered rows of several tables with their list names. */
    merge<Listed extends Row>(
        order: Order,
        lists: readonly {
            readonly name: string;
            readonly table: Table;
            readonly rows: readonly Listed[];
        }[],
        limit: number,
    ): { readonly name: string; readonly row: Listed }[] {
        // take every row with its list name and key
        const entries = lists.flatMap(({ name, table, rows }) =>
            rows.map((row) => ({ name, table, row, key: Key.name(table, Key.of(table, row)) })),
        );

        // sort and take the first
        entries.sort(
            (left, right) =>
                compareAcross(order, left.table, left.row, right.table, right.row) ||
                Order.codePoints(left.name, right.name) ||
                Order.codePoints(left.key, right.key),
        );

        return entries.slice(0, limit).map(({ name, row }) => ({ name, row }));
    },

    /** Compare two values with missing values lowest. */
    missingFirst(left: unknown, right: unknown): number {
        // fast-path equal values and place missing values first
        if (left === right) {
            return 0;
        }
        const isLeftMissing = left === null || left === undefined;
        const isRightMissing = right === null || right === undefined;
        if (isLeftMissing || isRightMissing) {
            return Number(isRightMissing) - Number(isLeftMissing);
        }

        // order text and numbers directly before falling back to general value ordering
        if (typeof left === "string" && typeof right === "string") {
            return Order.codePoints(left, right);
        } else if (typeof left === "number" && typeof right === "number") {
            return left < right ? -1 : 1;
        }

        // order present values of one kind
        const compared = Order.values(left, right);
        if (compared === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                "order is invalid: values of different kinds cannot be ordered",
            );
        }

        return compared;
    },

    /** Compare two present values as SQL does, absent for missing or mixed values. */
    values(left: unknown, right: unknown): number | undefined {
        // leave missing values unordered
        if (left === null || left === undefined || right === null || right === undefined) {
            return undefined;
        }

        // order text by code point, and numbers and booleans by value
        if (typeof left === "string" && typeof right === "string") {
            return Order.codePoints(left, right);
        } else if (
            (typeof left === "number" || typeof left === "bigint") &&
            (typeof right === "number" || typeof right === "bigint")
        ) {
            return numberOrder(left, right);
        } else if (typeof left === "boolean" && typeof right === "boolean") {
            return Number(left) - Number(right);
        }

        return undefined;
    },

    /** Compare text by code point, the UTF-8 byte order. */
    codePoints(left: string, right: string): number {
        // find the first differing UTF-16 unit
        const length = Math.min(left.length, right.length);
        let index = 0;
        while (index < length && left.charCodeAt(index) === right.charCodeAt(index)) {
            index += 1;
        }
        if (index === length) {
            return Math.sign(left.length - right.length);
        }
        const first = left.charCodeAt(index);
        const second = right.charCodeAt(index);
        if (!isSurrogate(first) && !isSurrogate(second)) {
            return first < second ? -1 : 1;
        }

        // compare the code points around a surrogate
        const start =
            index > 0 && (isLowSurrogate(first) || isLowSurrogate(second)) ? index - 1 : index;
        const leftPoint = codePoint(left, start);
        const rightPoint = codePoint(right, start);
        if (leftPoint === rightPoint) {
            return first < second ? -1 : 1;
        }

        return leftPoint < rightPoint ? -1 : 1;
    },

    /** Read the value a column sorts a row's value by: its declared position for an enum column. */
    rank<Value extends ColumnValue | undefined>(
        table: Table,
        column: string,
        value: Value,
    ): Value | number {
        // keep values of other columns, and missing ones
        const values = enumValues(table, column);
        if (values === undefined || typeof value !== "string") {
            return value;
        }

        // refuse a value the enum lacks, which its check keeps out of the column
        const index = values.indexOf(value);
        if (index === -1) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `value '${value}' is invalid: '${column}' takes '${values.join("', '")}'`,
            );
        }

        return index;
    },

    /** Render the value a key sorts by: an enum column's declared position, else the field. */
    sortKey(table: Table, key: OrderKey, namespace: Namespace): SQLWrapper {
        // rank an enum column's values in declared order
        const field = Order.expression(table, key.column, namespace);
        const values = enumValues(table, key.column);
        if (values === undefined) {
            return field;
        }
        const cases = values.map((value, index) => sql` WHEN ${value} THEN ${index}`);

        return sql`(CASE ${field}${sql.join(cases, sql.raw(""))} END)`;
    },

    /** Render a computed value, a key of a JSON column or a column to sort by. */
    expression(table: Table, name: string, namespace: Namespace = { extras: {} }): SQLWrapper {
        const expression = namespace.extras[name];

        return expression === undefined
            ? (JsonKey.of(table, name) ?? Order.column(table, name))
            : Expression.render(expression, table, namespace);
    },

    /** Bind a row's value to compare with a field's, as its column or key reads it. */
    bind(field: SQLWrapper, value: ColumnValue): SQLWrapper {
        // bind a key's value as JSON, a column's by its encoding, and a computed one as it is
        if (field instanceof JsonKey) {
            return field.bind(value);
        } else if (Column.is(field)) {
            return sql.param(value, field);
        } else {
            return sql`${value}`;
        }
    },
};

/** Match rows equal to a row's value of one key. */
function equal(table: Table, key: OrderKey, row: Row, namespace: Namespace): SQL {
    // match a missing value, or a present one bound as the field reads it
    const field = Order.sortKey(table, key, namespace);
    const value = Order.rank(table, key.column, JsonKey.read(row, key.column));

    return value === null || value === undefined
        ? sql`${field} IS NULL`
        : sql`${field} = ${bindSortKey(table, field, key, value)}`;
}

/** Match rows after a row's value of one key. */
function follow(table: Table, key: OrderKey, row: Row, namespace: Namespace): SQL {
    // follow a missing value by every present one when ascending
    const field = Order.sortKey(table, key, namespace);
    const value = Order.rank(table, key.column, JsonKey.read(row, key.column));
    if (value === null || value === undefined) {
        return key.direction === "asc" ? sql`${field} IS NOT NULL` : sql`false`;
    }

    // follow a present value by greater ones, or smaller and missing ones when descending
    const bound = bindSortKey(table, field, key, value);

    return key.direction === "asc"
        ? sql`${field} > ${bound}`
        : sql`(${field} < ${bound} OR ${field} IS NULL)`;
}

/** Bind a row's sort key: an enum's position as it is, else as the field reads it. */
function bindSortKey(
    table: Table,
    field: SQLWrapper,
    key: OrderKey,
    value: ColumnValue,
): SQLWrapper {
    return enumValues(table, key.column) === undefined ? Order.bind(field, value) : sql`${value}`;
}

/** Compare two rows, each of its own table, by an order, missing values lowest. */
function compareAcross(
    order: Order,
    leftTable: Table,
    left: Row,
    rightTable: Table,
    right: Row,
): number {
    for (const key of order) {
        // rank each value by its own table, then compare
        const compared = Order.missingFirst(
            Order.rank(leftTable, key.column, JsonKey.read(left, key.column)),
            Order.rank(rightTable, key.column, JsonKey.read(right, key.column)),
        );
        if (compared !== 0) {
            return key.direction === "asc" ? compared : -compared;
        }
    }

    return 0;
}

/** Read the values an enum column declares, in their order, absent for any other column. */
function enumValues(table: Table, column: string): readonly string[] | undefined {
    return table[TABLE].columns[column]?.definition.enumValues;
}

/** Compare two numbers or exact integers by value. */
function numberOrder(left: number | bigint, right: number | bigint): number {
    // order the lower value first
    if (left < right) {
        return -1;
    } else if (left > right) {
        return 1;
    } else {
        return 0;
    }
}

/** Read the code point at a position the comparison found inside the text. */
function codePoint(text: string, index: number): number {
    const point = text.codePointAt(index);
    if (point === undefined) {
        throw new RangeError(`code point at ${index} is missing in ${text.length} unit text`);
    }

    return point;
}

/** Report whether a UTF-16 unit is half of a surrogate pair. */
function isSurrogate(unit: number): boolean {
    return unit >= 0xd800 && unit <= 0xdfff;
}

/** Report whether a UTF-16 unit is the second half of a surrogate pair. */
function isLowSurrogate(unit: number): boolean {
    return unit >= 0xdc00 && unit <= 0xdfff;
}
