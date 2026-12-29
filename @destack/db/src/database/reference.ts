import { canonicalize, present } from "@destack/schema";
import type { DependentDescription } from "../dependent/description.ts";
import type { Dialect } from "../dialect/dialect.ts";
import type { TableState } from "../migration/state.ts";
import { elementValue, jsonElements } from "../query/statement.ts";
import { type SQL, sql } from "../sql/index.ts";
import type { Column, REFERENCE_ACTIONS } from "../table/column.ts";
import type { Row } from "../table/row.ts";
import { TABLE, type Table, type TableDefinition } from "../table/table.ts";

/** The rows of a table that reference another table's, and what a deletion of those does. */
export interface RowReference extends Omit<DependentDescription, "onDelete"> {
    /** What the database or a trigger does with them. */
    readonly onDelete: (typeof REFERENCE_ACTIONS)[number] | DependentDescription["onDelete"];
}

/** The references between tables. */
export const RowReference = {
    /** List the foreign keys of some tables. */
    foreignKeys(states: Iterable<TableState>): RowReference[] {
        return [...states].flatMap(({ table }) =>
            table.constraints.flatMap((constraint) =>
                constraint.kind === "foreignKey"
                    ? [
                          {
                              table: constraint.table,
                              source: table.name,
                              keys: constraint.columns.map((column, index) => ({
                                  column,
                                  references: present(
                                      constraint.references[index],
                                      `the column '${column}' references`,
                                  ),
                              })),
                              where: [],
                              onDelete: constraint.onDelete ?? "no action",
                          },
                      ]
                    : [],
            ),
        );
    },

    /** List the references that triggers follow when a row is deleted. */
    dependents(states: Iterable<TableState>): RowReference[] {
        return [...states].flatMap(({ dependents = [] }) => dependents);
    },

    /** Match some columns against values that `target` or `source` wrote. */
    matching(
        table: Table,
        names: readonly string[],
        values: readonly string[],
        dialect: Dialect,
    ): SQL {
        // bind them as one JSON array
        const columns = names.map((name) => propertyOf(table[TABLE], name)[1]);
        const elements = columns.map((column, index) => elementValue(column, index, dialect));
        const wanted = jsonElements(sql.param(`[${values.join(",")}]`), "wanted");

        return sql`(${sql.join(columns, sql`, `)}) IN (SELECT ${sql.join(elements, sql`, `)} FROM ${wanted})`;
    },

    /** Write the values by which a row is referenced, absent where one is null. */
    target({ keys }: RowReference, table: Table, row: Row): string | undefined {
        return valuesOf(
            table,
            row,
            keys.map(({ references }) => references),
        );
    },

    /** Write the values a row references, absent for a row without the reference. */
    source({ keys, where }: RowReference, table: Table, row: Row): string | undefined {
        // compare the columns that say which table it references
        const isMatching = where.every(({ column, value }) => {
            const [property, compared] = propertyOf(table[TABLE], column);
            const stored = row[property] ?? null;

            return (stored === null ? null : compared.definition.toJson(stored)) === value;
        });

        return isMatching
            ? valuesOf(
                  table,
                  row,
                  keys.map(({ column }) => column),
              )
            : undefined;
    },
};

/** Find a column of a table by its SQL name, with its property. */
export function propertyOf(definition: TableDefinition, name: string): readonly [string, Column] {
    return present(
        definition.entries.find(([, column]) => column.definition.name === name),
        `the column '${name}' of '${definition.name}'`,
    );
}

/** Write some columns of a row as text, absent where one is null. */
export function valuesOf(table: Table, row: Row, names: readonly string[]): string | undefined {
    // read each column as JSON
    const values = names.map((name) => {
        const [property, column] = propertyOf(table[TABLE], name);
        const value = row[property] ?? null;

        return value === null ? null : column.definition.toJson(value);
    });

    return values.includes(null) ? undefined : canonicalize(values);
}
