import { and, isNull, sql, type SQL, type SQLWrapper } from "../sql/index.ts";
import { TABLE, Table, type Select } from "../table/table.ts";
import { Column, type ColumnValue } from "../table/column.ts";
import type { Row } from "../table/row.ts";
import type { DatabaseEnvironment } from "../database/connection.ts";
import { Uuid } from "@destack/schema";
import { DatabaseError } from "../error/error.ts";
import { Condition, Scalar } from "./condition.ts";

/** Plain ASCII keys that need no JSON escaping. */
const PLAIN_KEY = /^[A-Za-z0-9_$-]+$/u;

/** The largest integer of a 32 bit column. */
const LARGEST_INTEGER = 2 ** 31 - 1;

/** The properties of a table's primary key, any property of a table whose columns are unknown. */
type KeyProperty<Definition extends Table> =
    string extends keyof Definition[typeof TABLE]["columns"]
        ? string
        : KnownKeyProperty<Definition>;

/** The properties of a known table's primary key. */
type KnownKeyProperty<Definition extends Table> = {
    [
        Property in keyof Definition[typeof TABLE]["columns"]
    ]: Definition[typeof TABLE]["columns"][Property]["definition"] extends {
        readonly primaryKey: true;
    }
        ? Property
        : never;
}[keyof Definition[typeof TABLE]["columns"]];

/** A row's primary key values. */
export type Key<Definition extends Table = Table> = Pick<
    Select<Definition>,
    KeyProperty<Definition>
>;

/** A table's primary key. */
export const Key = {
    /** Match the row with a row's key. */
    match(
        table: Table,
        row: Key,
        bind: (value: ColumnValue, column: Column) => SQLWrapper = (value, column) =>
            sql.param(value, column),
    ): SQL<boolean> {
        const [first, ...rest] = table[TABLE].key.map((property) => {
            const column = table[TABLE].column(property);
            const value = Key.value(table, row, property);

            return value === null
                ? isNull(column)
                : sql<boolean>`${column} = ${bind(value, column)}`;
        });
        if (first === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `'${table[TABLE].name}' is invalid: missing key`,
            );
        }

        return and(first, ...rest);
    },

    /** Match the rows with any of some keys. */
    any(table: Table, keys: readonly Key[]): Condition {
        return { OR: keys.map((key) => Key.where(table, key)) };
    },

    /** Match the row with a key, its values in their JSON form. */
    where(table: Table, key: Key): Condition {
        return Condition.equal(
            Object.fromEntries(
                table[TABLE].key.map((property) => [
                    property,
                    Scalar.parse(Key.json(table, property, Key.value(table, key, property))),
                ]),
            ),
        );
    },

    /** Build a row's key name from its table and key, alike in every dialect. */
    name(table: Table, row: Key): string {
        // write the JSON array of the table name and key values
        const definition = table[TABLE];
        const properties = definition.key;
        const tableName = PLAIN_KEY.test(definition.sqlName)
            ? `"${definition.sqlName}"`
            : JSON.stringify(definition.sqlName);
        let name = `[${tableName}`;
        for (const property of properties) {
            const value = Key.value(table, row, property);
            const column = definition.columns[property];
            const encoded =
                value === null || column === undefined || Column.isPlain(column)
                    ? value
                    : column.definition.toJson(value);
            const written =
                typeof encoded === "string" && PLAIN_KEY.test(encoded)
                    ? `"${encoded}"`
                    : JSON.stringify(encoded);
            name += `,${written}`;
        }

        return `${name}]`;
    },

    /** Write a value that no row has for a column of a unique key, a count making it different. */
    placeholder(
        table: Table,
        columns: readonly string[],
        count: number,
        environment: DatabaseEnvironment,
    ): Row {
        // number an integer below or above any other, and write a new text
        const { key, uniqueKeys } = table[TABLE];
        const replaceable = columns.filter((property) => !key.includes(property));
        for (const property of replaceable) {
            const { kind, reference, schema } = table[TABLE].column(property).definition;
            const values =
                kind === "integer"
                    ? [-count, LARGEST_INTEGER - count]
                    : kind === "text" && reference === undefined
                      ? [Uuid.v7(environment)]
                      : [];
            const value = values.find((each) => schema.safeParse(each).success);
            if (value !== undefined) {
                return { [property]: value };
            }
        }

        // else clear a column whose empty values repeat
        const cleared = replaceable.find(
            (property) =>
                table[TABLE].column(property).definition.nullable &&
                !uniqueKeys.some(
                    (each) => each.isNullsNotDistinct && each.columns.includes(property),
                ),
        );

        return cleared === undefined ? {} : { [cleared]: null };
    },

    /** Read a row's key from a record of its columns, failing for missing or non-scalar values. */
    of(table: Table, row: Row): Key {
        const key: Record<string, ColumnValue> = {};
        for (const property of table[TABLE].key) {
            const value = row[property];
            if (
                typeof value !== "string" &&
                typeof value !== "number" &&
                typeof value !== "bigint" &&
                typeof value !== "boolean" &&
                !(value instanceof Uint8Array)
            ) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `'${table[TABLE].name}' row is invalid: missing key value '${property}'`,
                );
            }
            key[property] = value;
        }

        return key;
    },

    /** Split a scalar condition with every key column into the key and remaining filters. */
    split(
        table: Table,
        where: Condition,
    ):
        | { readonly key: Key; readonly rest: readonly (readonly [string, ColumnValue])[] }
        | undefined {
        // require plain scalar equalities for every key column and any extra plain columns
        const definition = table[TABLE];
        const properties = definition.key;
        const key: Record<string, ColumnValue> = {};
        const rest: [string, ColumnValue][] = [];
        let keyCount = 0;
        for (const [property, value] of Object.entries(where)) {
            if (
                typeof value !== "string" &&
                typeof value !== "number" &&
                typeof value !== "boolean"
            ) {
                return undefined;
            }
            const column = definition.columns[property];
            if (column === undefined) {
                return undefined;
            }
            // collect primary key values
            if (properties.includes(property)) {
                key[property] = Column.isPlain(column) ? value : column.definition.fromJson(value);
                keyCount++;
            }
            // collect extra plain-column equalities for in-memory filtering
            else if (Column.isPlain(column)) {
                rest.push([property, value]);
            }
            // fall back when an extra column requires custom decoding or comparison
            else {
                return undefined;
            }
        }

        return keyCount === properties.length ? { key, rest } : undefined;
    },

    /** Read the key a condition selects by equal values of exactly the key's columns, if any. */
    from(table: Table, where: Condition): Key | undefined {
        const split = Key.split(table, where);

        return split !== undefined && split.rest.length === 0 ? split.key : undefined;
    },

    /** Read a row's key from the row's JSON form. */
    decode(table: Table, row: Readonly<Record<string, unknown>>): Key {
        const definition = table[TABLE];

        return Object.fromEntries(
            definition.key.map((name) => [
                name,
                definition.column(name).definition.fromJson(row[name]),
            ]),
        );
    },

    /** Report whether a row is one of its table's predefined rows, by key. */
    isPredefined(table: Table, row: Key): boolean {
        // skip keying a table without predefined rows
        const { predefined } = table[TABLE];
        if (predefined.length === 0) {
            return false;
        }

        // compare its key name with each predefined row's
        const name = Key.name(table, row);

        return predefined.some((entry) => Key.name(table, entry) === name);
    },

    /** Read a row's key from its name, refusing another table's. */
    parse(table: Table, name: string): Key {
        // require a JSON array starting with this table's SQL name
        const parsed: unknown = JSON.parse(name);
        const definition = table[TABLE];
        if (!Array.isArray(parsed) || typeof parsed[0] !== "string") {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `key name '${name}' is invalid: expected a table key array`,
            );
        }
        if (parsed[0] !== definition.sqlName) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `key name '${name}' is invalid: does not belong to '${definition.name}'`,
            );
        }

        // read each key value in key order
        const properties = definition.key;
        const key: Record<string, ColumnValue> = {};
        for (const [index, property] of properties.entries()) {
            const value: unknown = parsed[index + 1];
            if (value === undefined) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `key name '${name}' is invalid: missing '${property}'`,
                );
            }
            const column = definition.column(property);
            key[property] =
                Column.isPlain(column) &&
                (typeof value === "string" ||
                    typeof value === "number" ||
                    typeof value === "boolean" ||
                    value === null)
                    ? value
                    : column.definition.fromJson(value);
        }

        return key;
    },

    /** Read one key value of a row, refusing a row without it. */
    value(table: Table, row: Key, property: string): ColumnValue {
        const value = row[property];
        if (value === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `'${table[TABLE].name}' row is invalid: missing key value '${property}'`,
            );
        }

        return value;
    },

    /** Write one key value in its JSON form. */
    json(table: Table, property: string, value: ColumnValue): ColumnValue {
        return value === null ? null : table[TABLE].column(property).definition.toJson(value);
    },

    /** Write a key's values in JSON form, in key order. */
    tuple(table: Table, key: Key): ColumnValue[] {
        return table[TABLE].key.map((property) =>
            Key.json(table, property, Key.value(table, key, property)),
        );
    },
};
