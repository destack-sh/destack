import { type JsonValue, schema } from "@destack/schema";
import type { TableDefinition } from "./table.ts";
import type { ColumnDefinition } from "./column.ts";

/** The field validators of a record. */
export type Shape<Value> = { [Property in keyof Value]-?: schema.Schema<Value[Property]> };

/** The operations a record's validator checks: a selected, inserted or updated record. */
export type RecordOperation = "select" | "insert" | "update";

/** Build the field validators of a table's records for an operation. */
export function recordShape(
    table: TableDefinition,
    operation: RecordOperation,
): Record<string, schema.Schema> {
    const columns = fieldsOf(table, operation).map(
        ([property, definition]) =>
            [property, fieldOf(definition.schema, definition, operation)] as const,
    );

    return composed(table, operation, columns);
}

/** Build the field validators of a table's records for an operation, in JSON form. */
export function jsonShape(
    table: TableDefinition,
    operation: RecordOperation,
): Record<string, schema.Schema<JsonValue>> {
    const columns = fieldsOf(table, operation).map(
        ([property, definition]) =>
            [property, fieldOf(definition.json, definition, operation)] as const,
    );

    return composed(table, operation, columns);
}

/** Replace each composite's column validators with its value's, as its key column is. */
function composed<Value>(
    table: TableDefinition,
    operation: RecordOperation,
    columns: readonly (readonly [string, schema.Schema<Value | null>])[],
): Record<string, schema.Schema<Value | JsonValue | null>> {
    // keep the columns no composite stores
    const stored = new Set(table.stored(Object.keys(table.composites)));
    const kept = columns.filter(([property]) => !stored.has(property));

    // validate each composite as one value, as its key column is validated
    const values = Object.entries(table.composites).map(
        ([name, composite]): readonly [string, schema.Schema<JsonValue | null>] => [
            name,
            fieldOf<JsonValue>(
                operation === "select" ? composite.schema : composite.input,
                table.column(composite.keyColumn).definition,
                operation,
            ),
        ],
    );
    const fields: (readonly [string, schema.Schema<Value | JsonValue | null>])[] = [
        ...kept,
        ...values,
    ];

    return Object.fromEntries(fields);
}

/** List the columns a record of an operation has, generated ones selected alone. */
function fieldsOf(
    table: TableDefinition,
    operation: RecordOperation,
): (readonly [string, ColumnDefinition])[] {
    return table.entries.flatMap(([property, column]) =>
        operation !== "select" && column.definition.generated !== undefined
            ? []
            : [[property, column.definition] as const],
    );
}

/** Make a column's validator nullable where the column is, and optional where the operation is. */
function fieldOf<Value>(
    validator: schema.Schema<Value>,
    definition: ColumnDefinition,
    operation: RecordOperation,
): schema.Schema<Value | null> {
    // accept null in a nullable column
    const nullable = definition.nullable ? schema.nullable(validator) : validator;

    // leave out an updated column, or an inserted one with a default or null
    const isOptional =
        operation === "update" ||
        (operation === "insert" && (definition.nullable || definition.default !== undefined));

    return isOptional ? schema.exactOptional(nullable) : nullable;
}
