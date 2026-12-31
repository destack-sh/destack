import { JsonValue, schema } from "@destack/schema";
import { literal } from "../dialect/quote.ts";
import { DatabaseError } from "../error/error.ts";
import { dialectSQL, sql, type SQL, type SQLWrapper } from "../sql/index.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { Column, DriverValue } from "../table/column.ts";
import { TABLE, type Table } from "../table/table.ts";

/** The names of the keys of a row's JSON records, `column.key`, outside some composite fields. */
export type JsonKeyOf<Fields, Composite extends PropertyKey = never> = {
    readonly [Name in Exclude<keyof Fields, Composite> & string]: NonNullable<Fields[Name]> extends
        | Readonly<Record<string, unknown>>
        | undefined
        ? string extends keyof NonNullable<Fields[Name]>
            ? `${Name}.${string}`
            : never
        : never;
}[Exclude<keyof Fields, Composite> & string];

/** A key queries read from a JSON column, a name of letters, digits and underscores. */
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** A key of a JSON column's objects, named `column.key`, such as `properties.customer`. */
export class JsonKey implements SQLWrapper {
    /** The JSON column. */
    readonly column: Column;
    /** The key read from the column's objects. */
    readonly key: string;

    /** Read a key of a JSON column. */
    private constructor(column: Column, key: string) {
        this.column = column;
        this.key = key;
    }

    /** Read a name as a key of a table's JSON column, none for a name without a dot. */
    static of(table: Table, name: string): JsonKey | undefined {
        // leave a name without a dot
        const split = JsonKey.split(name);
        if (split === undefined) {
            return undefined;
        }

        // require a JSON column and a plain key
        const column = table[TABLE].columns[split.column];
        const { key } = split;
        if (column?.definition.kind !== "json" || !KEY.test(key)) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `field '${name}' is invalid: no key of a JSON column of '${table[TABLE].name}'`,
            );
        }

        return new JsonKey(column, key);
    }

    /** Split a name into its column and the key it reads, none for a name without a dot. */
    static split(name: string): { readonly column: string; readonly key: string } | undefined {
        const dot = name.indexOf(".");

        return dot === -1 ? undefined : { column: name.slice(0, dot), key: name.slice(dot + 1) };
    }

    /** Read a row's value of a column or of a key of a JSON column, null for a missing key. */
    static read<Value>(
        row: Readonly<Record<string, Value>>,
        name: string,
    ): Value | JsonValue | null | undefined {
        // read a column or computed value
        const split = JsonKey.split(name);
        if (split === undefined || Object.hasOwn(row, name)) {
            return row[name];
        }

        // read the key of the column's object
        const value = row[split.column];

        return typeof value === "object" &&
            !(value instanceof Uint8Array) &&
            JsonValue.isObject(value)
            ? (value[split.key] ?? null)
            : null;
    }

    /** Render the key's value as each dialect compares and sorts it natively, a null as missing. */
    getSQL(): SQL {
        return dialectSQL({
            sqlite: sql`(${this.column} ->> ${sql.raw(literal(`$.${this.key}`))})`,
            postgresql: sql`NULLIF(${this.column} -> ${sql.raw(literal(this.key))}, 'null'::jsonb)`,
        });
    }

    /** Render the key's value as text, as patterns and lengths read it. */
    text(): SQL {
        return dialectSQL({
            sqlite: sql`(${this.column} ->> ${sql.raw(literal(`$.${this.key}`))})`,
            postgresql: sql`(${this.column} ->> ${sql.raw(literal(this.key))})`,
        });
    }

    /** Render the key's value as JSON and select it as its value, null for a missing key. */
    json(): SQL<JsonValue> {
        const path = sql.raw(literal(`$.${this.key}`));
        const value = dialectSQL({
            sqlite: sql`(${this.column} -> ${path})`,
            postgresql: sql`CAST(${this.column} -> ${sql.raw(literal(this.key))} AS text)`,
        });

        return sql`NULLIF(${value}, 'null')`.mapWith((selected): JsonValue => {
            const text = schema.string().nullable().parse(selected);

            return text === null ? null : schema.json().parse(JSON.parse(text));
        });
    }

    /** Bind a value to compare with the key's value. */
    bind(value: unknown): SQL {
        return dialectSQL({
            sqlite: sql`${JsonKey.encode(value, "sqlite")}`,
            postgresql: sql`CAST(${JsonKey.encode(value, "postgresql")} AS jsonb)`,
        });
    }

    /** Read a placeholder as a value to compare with the key's value. */
    operand(placeholder: SQLWrapper): SQL {
        return dialectSQL({
            sqlite: sql`${placeholder}`,
            postgresql: sql`CAST(${placeholder} AS jsonb)`,
        });
    }

    /** Encode a compared value as each dialect reads a key: SQLite's scalar, PostgreSQL's JSON. */
    static encode(value: unknown, dialect: Dialect): DriverValue {
        // write JSON for PostgreSQL's jsonb
        if (dialect === "postgresql") {
            return JSON.stringify(value);
        }
        // write booleans as SQLite's 1 and 0, and text and numbers as they are
        else if (typeof value === "boolean") {
            return Number(value);
        } else if (typeof value === "string" || typeof value === "number") {
            return value;
        }
        // refuse a value no key compares with
        else {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `value is invalid: compares with a key as text, a number or a boolean, not '${typeof value}'`,
            );
        }
    }
}
