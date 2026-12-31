import { JsonValue, schema, toJsonSchema } from "@destack/schema";
import { inline } from "../sql/index.ts";
import { Dialect } from "../dialect/dialect.ts";
import { literal, quote } from "../dialect/quote.ts";
import { Column, COLUMN_KINDS, ElementKey, REFERENCE_ACTIONS } from "./column.ts";
import type { ForeignKey, Index, TableConstraint } from "./constraint.ts";
import { TABLE, type Table } from "./table.ts";
import { boundedName, qualify } from "./namespace.ts";
import { Condition } from "../query/condition.ts";

/** A column as the database stores it. */
export const ColumnDescription = schema.object({
    /** The SQL column name. */
    name: schema.string(),
    /** The logical value type. */
    kind: schema.enum(COLUMN_KINDS),
    /** The JSON Schema of the column's values. */
    value: schema.jsonObject(),
    /** The dialect-specific SQL type. */
    type: schema.string(),
    /** Whether the declaration allows NULL. */
    nullable: schema.boolean(),
    /** The SQL default expression. */
    default: schema.string().exactOptional(),
    /** The generated column expression and storage mode. */
    generated: schema
        .object({
            /** The storage mode, the dialect default when absent. */
            mode: schema.enum(["virtual", "stored"]).exactOptional(),
            /** The SQL generation expression. */
            expression: schema.string(),
        })
        .exactOptional(),
});
/** A column as the database stores it. */
export type ColumnDescription = schema.Infer<typeof ColumnDescription>;

/** A named table constraint as the database stores it. */
export const ConstraintDescription = schema.discriminatedUnion("kind", [
    schema.object({
        /** A primary key or unique constraint. */
        kind: schema.enum(["primaryKey", "unique"]),
        /** The SQL constraint name. */
        name: schema.string(),
        /** The constrained columns in declaration order. */
        columns: schema.array(schema.string()),
    }),
    schema.object({
        /** A foreign key. */
        kind: schema.literal("foreignKey"),
        /** The SQL constraint name. */
        name: schema.string(),
        /** The local column names. */
        columns: schema.array(schema.string()),
        /** The referenced table name. */
        table: schema.string(),
        /** The referenced column names in matching order. */
        references: schema.array(schema.string()),
        /** The SQL action when a referenced key changes. */
        onUpdate: schema.enum(REFERENCE_ACTIONS).exactOptional(),
        /** The SQL action when a referenced row is deleted. */
        onDelete: schema.enum(REFERENCE_ACTIONS).exactOptional(),
    }),
    schema.object({
        /** A check. */
        kind: schema.literal("check"),
        /** The SQL constraint name. */
        name: schema.string(),
        /** The SQL check expression. */
        expression: schema.string(),
    }),
]);
/** A named table constraint as the database stores it. */
export type ConstraintDescription = schema.Infer<typeof ConstraintDescription>;

/** An index as the database stores it. */
export const IndexDescription = schema.object({
    /** The SQL index name. */
    name: schema.string(),
    /** Whether the index enforces uniqueness. */
    unique: schema.boolean(),
    /** Indexed columns and expressions in index order. */
    columns: schema.array(
        schema.union([
            schema.object({
                /** The column. */
                column: schema.string(),
                /** Whether its nulls come first, which PostgreSQL declares. */
                nullsFirst: schema.literal(true).exactOptional(),
            }),
            schema.object({ expression: schema.string() }),
        ]),
    ),
    /** The SQL predicate of a partial index. */
    where: schema.string().exactOptional(),
    /** Whether a unique index treats nulls as equal values, which PostgreSQL declares. */
    nullsNotDistinct: schema.literal(true).exactOptional(),
});
/** An index as the database stores it. */
export type IndexDescription = schema.Infer<typeof IndexDescription>;

/** A table's columns, constraints and indexes. */
export const TableDescription = schema.object({
    /** The SQL dialect. */
    dialect: Dialect,
    /** The SQL table name. */
    name: schema.string(),
    /** Columns in declaration order. */
    columns: schema.array(ColumnDescription),
    /** Primary keys, unique constraints, foreign keys and checks. */
    constraints: schema.array(ConstraintDescription),
    /** Explicit indexes, including expression and partial indexes. */
    indexes: schema.array(IndexDescription),
});
/** A table's columns, constraints and indexes. */
export type TableDescription = schema.Infer<typeof TableDescription>;

/** A primary key or unique constraint over some columns. */
interface KeyConstraint {
    /** The constraint category. */
    readonly kind: "primaryKey" | "unique";
    /** The declared name. */
    readonly name: string | undefined;
    /** The constrained columns. */
    readonly columns: readonly Column[];
}

/** Describe a table in a dialect, once per table and dialect. */
export function describeTable(table: Table, dialect: Dialect): TableDescription {
    // reuse the table's description in the dialect
    const descriptions = table[TABLE].descriptions;
    const known = descriptions.get(dialect);
    if (known !== undefined) {
        return known;
    }

    // describe it once
    const described = describe(table, dialect);
    descriptions.set(dialect, described);

    return described;
}

/** Report whether two tables have the same description and edition in a dialect. */
export function isSameDefinition(table: Table, other: Table, dialect: Dialect): boolean {
    return (
        table === other ||
        (table[TABLE].edition === other[TABLE].edition &&
            JsonValue.equals(describeTable(table, dialect), describeTable(other, dialect)))
    );
}

/** Describe a table's columns, constraints and indexes in a dialect. */
function describe(table: Table, dialect: Dialect): TableDescription {
    // collect the declared constraints
    const definition = table[TABLE];
    const constraints = definition.constraints(dialect);
    const columns = Object.values(definition.columns);
    const described = {
        dialect,
        name: definition.sqlName,
        columns: columns.map((column) => describeColumn(column, dialect)),
        constraints: [
            ...uniqueKeys(table, constraints).map((key) => describeKey(table, key)),
            ...constraints
                .filter((value) => value.kind === "foreignKey")
                .map((key) => describeForeignKey(table, key)),
            ...constraints
                .filter((value) => value.kind === "check")
                .map((check) => ({
                    kind: "check" as const,
                    name: check.name,
                    expression: inline(Condition.render(check.condition, table), dialect),
                })),
            ...columns.flatMap((column) => describeEnum(table, column)),
        ],
        indexes: constraints
            .filter((value) => value.kind === "index")
            .filter((index) => !index.isMultikey)
            .map((index) => describeIndex(table, index, dialect)),
    };

    // refuse a name the table's constraints and indexes take twice
    const names = [...described.constraints, ...described.indexes].map((entry) => entry.name);
    const repeated = names.find((name, position) => names.indexOf(name) !== position);
    if (repeated !== undefined) {
        throw new TypeError(`table '${definition.sqlName}' declares '${repeated}' twice`);
    }

    return described;
}

/** Describe a column. */
export function describeColumn(
    column: Pick<Column, "definition">,
    dialect: Dialect,
): ColumnDescription {
    const definition = column.definition;

    return {
        name: definition.name,
        kind: definition.kind,
        value: JsonValue.object(toJsonSchema(definition.json)),
        type: definition.types[dialect],
        nullable: definition.nullable,
        ...(definition.default === undefined
            ? {}
            : {
                  default: Column.literal(definition, definition.default, dialect),
              }),
        ...(definition.generated === undefined
            ? {}
            : {
                  generated: {
                      mode: definition.generated.mode,
                      expression: inline(
                          typeof definition.generated.expression === "function"
                              ? definition.generated.expression()
                              : definition.generated.expression,
                          dialect,
                      ),
                  },
              }),
    };
}

/** Gather a table's primary key and unique constraints. */
function uniqueKeys(table: Table, constraints: readonly TableConstraint[]): KeyConstraint[] {
    const definition = table[TABLE];

    return [
        ...(definition.key.length === 0
            ? []
            : [
                  {
                      kind: "primaryKey" as const,
                      name: undefined,
                      columns: definition.key.map((property) => definition.column(property)),
                  },
              ]),
        ...Object.values(definition.columns).flatMap((column) => {
            const unique = column.definition.unique;

            return unique === undefined
                ? []
                : [{ kind: "unique" as const, name: unique.name, columns: [column] }];
        }),
        ...constraints.flatMap((constraint) =>
            constraint.kind === "unique"
                ? [{ kind: "unique" as const, name: constraint.name, columns: constraint.columns }]
                : [],
        ),
    ];
}

/** Describe a primary key or unique constraint. */
function describeKey(table: Table, key: KeyConstraint): ConstraintDescription {
    const definition = table[TABLE];

    return {
        kind: key.kind,
        name:
            (key.name === undefined ? undefined : qualify(definition.package, key.name)) ??
            derivedName(
                definition.sqlName,
                key.columns,
                key.kind === "primaryKey" ? "pk" : "unique",
            ),
        columns: key.columns.map((column) => column.definition.name),
    };
}

/** Describe a foreign key. */
function describeForeignKey(table: Table, key: ForeignKey): ConstraintDescription {
    const foreignColumns = key.foreignColumns.map((column) => column.definition.name);

    return {
        kind: "foreignKey",
        name:
            key.name ??
            derivedName(
                table[TABLE].sqlName,
                key.columns,
                `${key.references}_${foreignColumns.join("_")}_fk`,
            ),
        columns: key.columns.map((column) => column.definition.name),
        table: key.references,
        references: foreignColumns,
        ...(key.actions.onDelete === undefined ? {} : { onDelete: key.actions.onDelete }),
        ...(key.actions.onUpdate === undefined ? {} : { onUpdate: key.actions.onUpdate }),
    };
}

/** Describe the check limiting an enum column to its values. */
function describeEnum(table: Table, column: Column): ConstraintDescription[] {
    const values = column.definition.enumValues;

    return values === undefined
        ? []
        : [
              {
                  kind: "check",
                  name: derivedName(table[TABLE].sqlName, [column], "enum"),
                  expression: `${quote(column.definition.name)} IN (${values.map(literal).join(", ")})`,
              },
          ];
}

/** The key of a nullable column in a SQLite index that takes nulls as equal. */
export const NullsEqualKey = {
    /** Write the expression, which gives a null the empty blob that no value equals. */
    write(column: string): string {
        return `coalesce(${quote(column)}, X'')`;
    },

    /** Read the column of the expression, absent for another one. */
    read(expression: string): string | undefined {
        const [, quoted] = /^coalesce\((".+"), X''\)$/u.exec(expression) ?? [];

        return quoted?.slice(1, -1).replaceAll('""', '"');
    },
};

/** List the column names of each unique key that a table has beside its primary one. */
export function describedKeys({ constraints, indexes }: TableDescription): string[][] {
    return [
        ...constraints.flatMap((each) => (each.kind === "unique" ? [each.columns] : [])),
        ...indexes
            .filter((index) => index.unique)
            .map((index) =>
                index.columns.flatMap((key) => {
                    // read the column of a nulls-equal key, as an index describes it
                    const name = "column" in key ? key.column : NullsEqualKey.read(key.expression);

                    return name === undefined ? [] : [name];
                }),
            ),
    ];
}

/** Describe an index over columns or expressions. */
function describeIndex(table: Table, index: Index, dialect: Dialect): IndexDescription {
    return {
        name: qualify(table[TABLE].package, index.name),
        unique: index.isUnique,
        columns: index.columns.map((column) => {
            // key a nullable column of a nulls-equal SQLite index by a blob no value equals
            if (
                column instanceof Column &&
                index.isNullsNotDistinct &&
                dialect === "sqlite" &&
                column.definition.nullable
            ) {
                return { expression: NullsEqualKey.write(column.definition.name) };
            }
            // key a column or an expression, refusing an element key a plain index cannot hold
            else if (column instanceof Column) {
                const { name, nullable } = column.definition;

                return dialect === "postgresql" && nullable
                    ? { column: name, nullsFirst: true as const }
                    : { column: name };
            } else if (column instanceof ElementKey) {
                throw new TypeError(
                    `index '${index.name}' keys array elements: describe its entries`,
                );
            } else {
                return { expression: inline(column, dialect) };
            }
        }),
        ...(index.isNullsNotDistinct && dialect === "postgresql"
            ? { nullsNotDistinct: true as const }
            : {}),
        ...(index.predicate === undefined
            ? {}
            : { where: inline(Condition.render(index.predicate, table), dialect) }),
    };
}

/** Derive a constraint name within the identifier limit. */
function derivedName(table: string, columns: readonly Column[], suffix: string): string {
    return boundedName(
        [table, ...columns.map((column) => column.definition.name), suffix].join("_"),
    );
}
