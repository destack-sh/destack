import { dialectSQL, sql, type SQL } from "../sql/index.ts";
import { DatabaseError } from "../error/error.ts";
import { TABLE, type Table } from "../table/table.ts";
import type { ColumnKind, ColumnValue } from "../table/column.ts";
import type { Namespace } from "../query/namespace.ts";
import { Search } from "../search/search.ts";
import {
    type JsonObject,
    JsonValue,
    Edition,
    mapValues,
    PlainDate,
    present,
    schema,
} from "@destack/schema";
import { Condition, Scalar, type JsonCondition } from "../query/condition.ts";

/** The most terms one expression has, bounding compiled SQL; computed fields use under ten. */
const EXPRESSION_TERMS = 64;

/** The most buckets one expression sorts values into: the days of a leap year. */
const BUCKETS = 366;

/** The start of a bucket: a number, or a date among dates. */
export type BucketStart = number | PlainDate;

/** The kind an expression reads from a column of each kind it can compute over. */
const KINDS: Readonly<Partial<Record<ColumnKind, Kind>>> = {
    integer: "integer",
    real: "real",
    text: "text",
    boolean: "boolean",
    json: "json",
};

/** The kind a related column yields to a lookup or rollup, for the scalar kinds. */
const SCALAR_KINDS: Readonly<Partial<Record<ColumnKind, ScalarKind>>> = {
    integer: "integer",
    real: "real",
    text: "text",
};

/** Read a selected text value from a database driver. */
function readSelectedText(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    throw new TypeError("selected text value is not a string");
}

/** Read a selected number from a database driver: number, bigint or PostgreSQL decimal text. */
function readSelectedNumber(value: unknown): number {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    } else if (typeof value === "bigint" || typeof value === "string") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }
    throw new TypeError("selected number value is invalid");
}

/** The kinds an expression yields. */
type Kind = "integer" | "real" | "text" | "boolean" | "json";

/** The kinds a JSON scalar reads as. */
export const ScalarKind = schema.enum(["integer", "real", "text"]);
/** The kinds a JSON scalar reads as. */
export type ScalarKind = schema.Infer<typeof ScalarKind>;

/** A value computed from one row, alike in SQL and memory. */
export type Expression =
    | { readonly kind: "column"; readonly name: string }
    | { readonly kind: "literal"; readonly value: Scalar }
    | {
          readonly kind: "add" | "subtract" | "multiply" | "divide";
          readonly left: Expression;
          readonly right: Expression;
      }
    | { readonly kind: "coalesce"; readonly values: readonly Expression[] }
    | { readonly kind: "lookup"; readonly via: string; readonly column: string }
    | RollupExpression
    | { readonly kind: "json"; readonly value: JsonValue }
    | { readonly kind: "path"; readonly of: Expression; readonly keys: readonly string[] }
    | { readonly kind: "object"; readonly fields: Readonly<Record<string, Expression>> }
    | {
          readonly kind: "case";
          readonly of: Expression;
          readonly cases: readonly {
              readonly when: string | number;
              readonly then: Expression;
          }[];
          readonly otherwise: Expression;
      }
    | { readonly kind: "scalar"; readonly of: Expression; readonly as: ScalarKind }
    | { readonly kind: "bucket"; readonly of: Expression; readonly starts: readonly BucketStart[] }
    | { readonly kind: "before"; readonly of: Expression; readonly separator: string }
    | {
          readonly kind: "replace";
          readonly of: Expression;
          readonly search: string;
          readonly replacement: string;
      }
    | { readonly kind: "relevance"; readonly columns: readonly string[]; readonly search: string };

/** How a rollup measures related rows. */
export const Rollup = schema.enum(["count", "sum", "avg", "min", "max", "first", "last"]);
/** How a rollup measures related rows. */
export type Rollup = schema.Infer<typeof Rollup>;

/** The rollups that take the value of the row at one end of an order. */
export const RollupEnd = schema.enum(["first", "last"]);
/** The rollups that take the value of the row at one end of an order. */
export type RollupEnd = schema.Infer<typeof RollupEnd>;

/** A rollup over a relation's rows. */
export type RollupExpression =
    | {
          /** Measure a relation's rows. */
          readonly kind: "rollup";
          /** The aggregate. */
          readonly function: Exclude<Rollup, RollupEnd>;
          /** The relation, by the name its host declares. */
          readonly via: string;
          /** The measured column of the related rows, absent for a count. */
          readonly column?: string;
          /** The condition the measured rows meet. */
          readonly where: JsonCondition;
      }
    | {
          /** Measure a relation's rows. */
          readonly kind: "rollup";
          /** Take the value of the first or last row. */
          readonly function: RollupEnd;
          /** The relation, by the name its host declares. */
          readonly via: string;
          /** The measured column of the related rows. */
          readonly column: string;
          /** The column that orders the related rows. */
          readonly by: string;
          /** The condition the measured rows meet. */
          readonly where: JsonCondition;
      };

/** The options of each rollup measure. */
export type RollupOptionsOf<Measure extends Rollup> = Measure extends "count"
    ? [options?: { readonly where?: JsonCondition }]
    : Measure extends RollupEnd
      ? [
            options: {
                readonly column: string;
                readonly by: string;
                readonly where?: JsonCondition;
            },
        ]
      : [options: { readonly column: string; readonly where?: JsonCondition }];

/** The related rows an expression reads. */
export interface RelationReader {
    /** Read a column of the related row, as rows store it. */
    readonly lookup: (via: string, column: string) => ColumnValue;
    /** Measure the related rows meeting a condition. */
    readonly rollup: (rollup: RelationRollup) => ColumnValue;
}

/** A rollup with its condition resolved. */
export type RelationRollup = Resolved<RollupExpression>;

/** Each rollup variant with its condition resolved. */
type Resolved<Each> = Each extends RollupExpression
    ? Omit<Each, "where"> & { readonly where: Condition }
    : never;

/** The schema of an expression. */
const expressionSchema: schema.Schema<Expression> = schema.lazy(() =>
    schema.discriminatedUnion("kind", [
        schema.object({
            /** Read a column. */
            kind: schema.literal("column"),
            /** The column's property. */
            name: schema.string().min(1),
        }),
        schema.object({
            /** Embed a value. */
            kind: schema.literal("literal"),
            /** The value. */
            value: Scalar,
        }),
        schema.object({
            /** Combine two numbers. */
            kind: schema.enum(["add", "subtract", "multiply", "divide"]),
            /** The left operand. */
            left: expressionSchema,
            /** The right operand. */
            right: expressionSchema,
        }),
        schema.object({
            /** Take the first present value. */
            kind: schema.literal("coalesce"),
            /** The values in order. */
            values: schema.array(expressionSchema).min(1),
        }),
        schema.object({
            /** Read a column of the one row a relation relates. */
            kind: schema.literal("lookup"),
            /** The relation, by the name its host declares. */
            via: schema.string().min(1),
            /** The related row's column, by property. */
            column: schema.string().min(1),
        }),
        schema.discriminatedUnion("function", [
            schema.object({
                /** Measure a relation's rows. */
                kind: schema.literal("rollup"),
                /** The aggregate. */
                function: Rollup.exclude(["first", "last"]),
                /** The relation, by the name its host declares. */
                via: schema.string().min(1),
                /** The measured column of the related rows, absent for a count. */
                column: schema.string().min(1).exactOptional(),
                /** The condition the measured rows meet. */
                where: schema.lazy(() => Condition.schema),
            }),
            schema.object({
                /** Measure a relation's rows. */
                kind: schema.literal("rollup"),
                /** Take the value of the first or last row. */
                function: RollupEnd,
                /** The relation, by the name its host declares. */
                via: schema.string().min(1),
                /** The measured column of the related rows. */
                column: schema.string().min(1),
                /** The column that orders the related rows. */
                by: schema.string().min(1),
                /** The condition the measured rows meet. */
                where: schema.lazy(() => Condition.schema),
            }),
        ]),
        schema.object({
            /** Embed a JSON value. */
            kind: schema.literal("json"),
            /** The value. */
            value: schema.json(),
        }),
        schema.object({
            /** Read the JSON inside a JSON value. */
            kind: schema.literal("path"),
            /** The JSON value. */
            of: expressionSchema,
            /** The object keys leading to the nested value. */
            keys: schema.array(schema.string().min(1)).min(1),
        }),
        schema.object({
            /** Build a JSON object. */
            kind: schema.literal("object"),
            /** The values by key. */
            fields: schema.record(schema.string().min(1), expressionSchema),
        }),
        schema.object({
            /** Map listed values to results. */
            kind: schema.literal("case"),
            /** The value compared. */
            of: expressionSchema,
            /** The results by value, first match first. */
            cases: schema
                .array(
                    schema.object({
                        /** The value matched. */
                        when: schema.union([schema.string(), schema.number()]),
                        /** The result. */
                        then: expressionSchema,
                    }),
                )
                .min(1),
            /** The result for any other value. */
            otherwise: expressionSchema,
        }),
        schema.object({
            /** Read a JSON scalar as a number or text. */
            kind: schema.literal("scalar"),
            /** The JSON value. */
            of: expressionSchema,
            /** The kind read. */
            as: ScalarKind,
        }),
        schema.object({
            /** Read the start of the bucket a number or a date is in. */
            kind: schema.literal("bucket"),
            /** The number, or the date. */
            of: expressionSchema,
            /** The starts of the buckets, ascending. */
            starts: schema
                .array(schema.union([schema.number(), PlainDate]))
                .min(1)
                .max(BUCKETS),
        }),
        schema.object({
            /** Read the text before a separator. */
            kind: schema.literal("before"),
            /** The text. */
            of: expressionSchema,
            /** The separator. */
            separator: schema.string().min(1),
        }),
        schema.object({
            /** Replace every occurrence of a text. */
            kind: schema.literal("replace"),
            /** The text. */
            of: expressionSchema,
            /** The text replaced. */
            search: schema.string().min(1),
            /** The text in its place. */
            replacement: schema.string(),
        }),
        schema.object({
            /** Score how relevant searched text columns are to a search. */
            kind: schema.literal("relevance"),
            /** The columns' properties, the most important first. */
            columns: schema.array(schema.string().min(1)).min(1),
            /** The search. */
            search: schema.string().min(1),
        }),
    ]),
);

/** A value computed from one row, alike in SQL and memory. */
export const Expression = {
    /** The schema of an expression. */
    schema: expressionSchema,

    /** Read a column. */
    column: (name: string): Expression => ({ kind: "column", name }),
    /** Embed a value. */
    literal: (value: Scalar): Expression => ({ kind: "literal", value }),
    /** Add two numbers. */
    add: (left: Expression, right: Expression): Expression => ({
        kind: "add",
        left,
        right,
    }),
    /** Subtract a number from another. */
    subtract: (left: Expression, right: Expression): Expression => ({
        kind: "subtract",
        left,
        right,
    }),
    /** Multiply two numbers. */
    multiply: (left: Expression, right: Expression): Expression => ({
        kind: "multiply",
        left,
        right,
    }),
    /** Divide a number by another, missing on zero. */
    divide: (left: Expression, right: Expression): Expression => ({
        kind: "divide",
        left,
        right,
    }),
    /** Take the first present value. */
    coalesce: (...values: Expression[]): Expression => ({
        kind: "coalesce",
        values,
    }),
    /** Read a column of the related row. */
    lookup: (via: string, column: string): Expression => ({ kind: "lookup", via, column }),
    /** Measure a relation's rows meeting a condition. */
    rollup: <const Measure extends Rollup>(
        measure: Measure,
        via: string,
        ...[options]: RollupOptionsOf<Measure>
    ): RollupExpression => {
        // read the options the measure takes
        const kind: Rollup = measure;
        const where = options?.where ?? {};
        const column = options !== undefined && "column" in options ? options.column : undefined;
        const by = options !== undefined && "by" in options ? options.by : undefined;

        // take the value of the first or last row
        if (kind === "first" || kind === "last") {
            return {
                kind: "rollup",
                function: kind,
                via,
                column: present(column, `a ${kind} rollup's column`),
                by: present(by, `a ${kind} rollup's order`),
                where,
            };
        }

        return {
            kind: "rollup",
            function: kind,
            via,
            ...(column === undefined ? {} : { column }),
            where,
        };
    },
    /** Embed a JSON value. */
    json: (value: JsonValue): Expression => ({ kind: "json", value }),
    /** Read the JSON inside a JSON value by object keys, missing when absent. */
    path: (of: Expression, ...keys: string[]): Expression => ({ kind: "path", of, keys }),
    /** Build a JSON object from values by key. */
    object: (fields: Readonly<Record<string, Expression>>): Expression => ({
        kind: "object",
        fields,
    }),
    /** Map listed values to results, and any other value to a fallback result. */
    case: (
        of: Expression,
        cases: readonly { readonly when: string | number; readonly then: Expression }[],
        otherwise: Expression,
    ): Expression => ({ kind: "case", of, cases, otherwise }),
    /** Read a JSON scalar as a number or text. */
    scalar: (of: Expression, as: ScalarKind): Expression => ({ kind: "scalar", of, as }),
    /** Read the latest start at or before a number or a date, null before the first. */
    bucket: (of: Expression, starts: readonly BucketStart[]): Expression => ({
        kind: "bucket",
        of,
        starts,
    }),
    /** Read the text before a separator's first occurrence, all of it without one. */
    before: (of: Expression, separator: string): Expression => ({
        kind: "before",
        of,
        separator,
    }),
    /** Replace every occurrence of a text by another. */
    replace: (of: Expression, search: string, replacement: string): Expression => ({
        kind: "replace",
        of,
        search,
        replacement,
    }),

    /** Score how relevant searched text columns are to a search, the most important one first. */
    relevance: (columns: readonly string[], search: string): Expression => ({
        kind: "relevance",
        columns,
        search,
    }),

    /** Count an expression's terms. */
    terms(expression: Expression): number {
        let count = 0;
        visit(expression, () => {
            count += 1;
        });

        return count;
    },

    /** List the lookups of an expression. */
    lookups(expression: Expression): { readonly via: string; readonly column: string }[] {
        const found: { readonly via: string; readonly column: string }[] = [];
        visit(expression, (entry) => {
            if (entry.kind === "lookup") {
                found.push({ via: entry.via, column: entry.column });
            }
        });

        return found;
    },

    /** List the rollups of an expression. */
    rollups(expression: Expression): Extract<Expression, { readonly kind: "rollup" }>[] {
        const found: Extract<Expression, { readonly kind: "rollup" }>[] = [];
        visit(expression, (entry) => {
            if (entry.kind === "rollup") {
                found.push(entry);
            }
        });

        return found;
    },

    /** List the related columns a rollup reads, none for a count. */
    rollupColumns(rollup: RollupExpression | RelationRollup): readonly string[] {
        if (rollup.function === "first" || rollup.function === "last") {
            return [rollup.column, rollup.by];
        }

        return rollup.function === "count" || rollup.column === undefined ? [] : [rollup.column];
    },

    /** List the columns an expression reads. */
    columns(expression: Expression): Set<string> {
        const names = new Set<string>();
        visit(expression, (entry) => {
            if (entry.kind === "column") {
                names.add(entry.name);
            } else if (entry.kind === "relevance") {
                entry.columns.forEach((column) => names.add(column));
            }
        });

        return names;
    },

    /** Rename the columns an expression reads. */
    rename(expression: Expression, name: (column: string) => string): Expression {
        return rewrite(
            expression,
            (column) => ({ ...column, name: name(column.name) }),
            (columns) => columns.map(name),
        );
    },

    /** Replace each column an expression reads by a named expression of that name, if any. */
    inline(expression: Expression, named: Readonly<Record<string, Expression>>): Expression {
        return rewrite(
            expression,
            (column) => named[column.name] ?? column,
            (columns) => columns,
        );
    },

    /** Upgrade a record to a later edition, a partial one only in fields with a given source. */
    upgrade(
        convert: Readonly<Record<number, Readonly<Record<string, Expression>>>>,
        record: JsonObject,
        from: number,
        to: number,
        extent: "whole" | "partial" = "whole",
    ): Record<string, JsonValue> {
        const converted: Record<string, JsonValue> = Object.fromEntries(JsonValue.entries(record));
        for (const [, assignments] of Edition.between(convert, from, to)) {
            // compute each field, skipping nulls and a partial record's without a given source
            // NOTE #Incomplete: a partial record's field with several sources reads those not given as null
            const fields: Record<string, JsonValue> = {};
            for (const [field, expression] of Object.entries(assignments)) {
                const value = Expression.evaluate(expression, converted);
                const isAbsent = [...Expression.columns(expression)].every(
                    (column) => !(column in converted),
                );
                const isSkipped = isAbsent && (value === null || extent === "partial");
                if (!isSkipped) {
                    fields[field] = value;
                }
            }
            Object.assign(converted, fields);
        }

        return converted;
    },

    /** Compute an expression over a row as SQL does. */
    evaluate(
        expression: Expression,
        row: Readonly<Record<string, ColumnValue>>,
        related?: RelationReader,
    ): JsonValue {
        switch (expression.kind) {
            case "json":
                return expression.value;
            case "path":
                return evaluatePath(expression, row, related);
            case "object":
                return Object.fromEntries(
                    Object.entries(expression.fields).map(([key, value]) => [
                        key,
                        Expression.evaluate(value, row, related),
                    ]),
                );
            case "case": {
                // take the first matching result, else the fallback
                const value = Expression.evaluate(expression.of, row, related);
                const match = expression.cases.find((entry) => entry.when === value);

                return Expression.evaluate(match?.then ?? expression.otherwise, row, related);
            }
            case "scalar":
                return evaluateScalar(expression, row, related);
            case "bucket":
                return evaluateBucket(expression, row, related);
            case "before":
                return evaluateBefore(expression, row, related);
            case "replace":
                return evaluateReplace(expression, row, related);
            case "column":
                return jsonOf(row[expression.name], expression.name);
            case "literal":
                return expression.value;
            case "add":
            case "subtract":
            case "multiply":
            case "divide":
                return evaluateArithmetic(expression, row, related);
            case "coalesce":
                return (
                    expression.values
                        .map((value) => Expression.evaluate(value, row, related))
                        .find((value) => value !== null) ?? null
                );
            case "lookup":
            case "rollup":
                return evaluateRelated(expression, related);
            case "relevance": {
                // score no text as empty
                const texts = expression.columns.map((column) => row[column]);

                return Search.parse(expression.search).relevance(
                    texts.map((text) => (typeof text === "string" ? text : "")),
                );
            }
        }
    },

    /** Require a bounded expression over numeric or text columns. */
    require(expression: Expression, table: Table, namespace: Namespace = { extras: {} }): void {
        // bound the size
        if (Expression.terms(expression) > EXPRESSION_TERMS) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `expression is invalid: has more than ${EXPRESSION_TERMS} terms`,
            );
        }

        // require arithmetic over numbers, and a number or text result
        const kind = kindOf(expression, table, namespace);
        if (kind === undefined || kind === "boolean") {
            throw DatabaseError.of(
                "QUERY_INVALID",
                "expression is invalid: mixes numbers with other values",
            );
        } else if (kind === "json") {
            throw DatabaseError.of(
                "QUERY_INVALID",
                "expression is invalid: JSON result, so read a scalar from it",
            );
        }
    },

    /** Read the kind an expression yields. */
    kind(expression: Expression, table: Table, namespace: Namespace = { extras: {} }): Kind {
        // read an all-null expression as real
        const kind = Expression.kindOf(expression, table, namespace);

        return kind === "null" ? "real" : kind;
    },

    /** Read the kind of an expression's value over a row, null for one null in every row. */
    kindOf(
        expression: Expression,
        table: Table,
        namespace: Namespace = { extras: {} },
    ): Kind | "null" {
        const kind = kindOf(expression, table, namespace);
        if (kind === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                "expression is invalid: mixes numbers with other values",
            );
        }

        return kind;
    },

    /** Render an expression as SQL, numbers as 64-bit floats. */
    render(expression: Expression, table: Table, namespace: Namespace = { extras: {} }): SQL {
        return renderAs(
            expression,
            Expression.kind(expression, table, namespace),
            table,
            namespace,
        );
    },

    /** Render a scalar expression for a selection, read back as text or a number by its kind. */
    select(expression: Expression, table: Table, namespace: Namespace = { extras: {} }): SQL {
        const kind = Expression.kind(expression, table, namespace);
        const rendered = renderAs(expression, kind, table, namespace);

        return kind === "text"
            ? rendered.mapWith(readSelectedText)
            : rendered.mapWith(readSelectedNumber);
    },
};

/** Visit an expression and its subexpressions. */
function visit(expression: Expression, visitor: (entry: Expression) => void): void {
    visitor(expression);
    if (
        expression.kind === "add" ||
        expression.kind === "subtract" ||
        expression.kind === "multiply" ||
        expression.kind === "divide"
    ) {
        visit(expression.left, visitor);
        visit(expression.right, visitor);
    } else if (expression.kind === "coalesce") {
        for (const value of expression.values) {
            visit(value, visitor);
        }
    } else if (
        expression.kind === "path" ||
        expression.kind === "scalar" ||
        expression.kind === "bucket" ||
        expression.kind === "before" ||
        expression.kind === "replace"
    ) {
        visit(expression.of, visitor);
    } else if (expression.kind === "object") {
        for (const value of Object.values(expression.fields)) {
            visit(value, visitor);
        }
    } else if (expression.kind === "case") {
        visit(expression.of, visitor);
        for (const entry of expression.cases) {
            visit(entry.then, visitor);
        }
        visit(expression.otherwise, visitor);
    }
}

/** Render an expression as SQL of a kind. */
function renderAs(expression: Expression, kind: Kind, table: Table, namespace: Namespace): SQL {
    switch (expression.kind) {
        case "json":
            return json(sql`${JSON.stringify(expression.value)}`);
        case "path":
            return renderPath(expression, table, namespace);
        case "object":
            return renderObject(expression, table, namespace);
        case "case":
            return renderCase(expression, kind, table, namespace);
        case "scalar":
            return renderScalar(expression, table, namespace);
        case "bucket":
            return renderBucket(expression, table, namespace);
        case "before":
            return renderBefore(expression, table, namespace);
        case "replace":
            return renderReplace(expression, table, namespace);
        case "column":
            return renderColumn(expression, kind, table);
        case "literal":
            return renderLiteral(expression, kind);
        case "add":
        case "subtract":
        case "multiply": {
            const operator = { add: "+", subtract: "-", multiply: "*" }[expression.kind];
            const left = renderAs(expression.left, "real", table, namespace);
            const right = renderAs(expression.right, "real", table, namespace);

            return sql`(${left} ${sql.raw(operator)} ${right})`;
        }
        case "divide": {
            // divide, missing on zero
            const left = renderAs(expression.left, "real", table, namespace);
            const right = renderAs(expression.right, "real", table, namespace);

            return sql`(${left} / NULLIF(${right}, 0))`;
        }
        case "coalesce":
            return sql`COALESCE(${sql.join(
                expression.values.map((value) => renderAs(value, kind, table, namespace)),
                sql`, `,
            )})`;
        case "lookup": {
            // read the related value
            const value = sql`${requireRelation(namespace.lookup, "looks up", expression.via, table)(expression.via, expression.column).value}`;

            return kind === "text" ? value : float(value);
        }
        case "rollup": {
            // measure the related rows
            const rollup = requireRelation(namespace.rollup, "measures", expression.via, table);
            const value = sql`${rollup(expression).value}`;

            return kind === "text" ? value : float(value);
        }
        case "relevance": {
            // score by the table's full-text index
            const definition = table[TABLE];
            const { columns, key } = definition;

            return definition.requireFullText().relevance(
                Search.parse(expression.search),
                expression.columns.map((property) => ({
                    property,
                    column: present(columns[property], "a scored column"),
                })),
                key.map((name) => present(columns[name], "a key column")),
            );
        }
    }
}

/** Read the kind an expression yields, absent when kinds mix or columns are unknown. */
function kindOf(
    expression: Expression,
    table: Table,
    namespace: Namespace,
): Kind | "null" | undefined {
    switch (expression.kind) {
        case "json":
            return "json";
        case "path":
        case "scalar":
            // read inside JSON only
            if (kindOf(expression.of, table, namespace) !== "json") {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    `expression is invalid: reads a ${expression.kind} of a value that is not JSON`,
                );
            }

            return expression.kind === "path" ? "json" : expression.as;
        case "bucket": {
            // compare numbers with numbers, and dates as their text
            const kind = kindOf(expression.of, table, namespace);
            const isText = typeof expression.starts[0] === "string";
            const isOther = kind === "boolean" || kind === "json" || (kind === "text") !== isText;
            const isMixed = expression.starts.some(
                (start) => (typeof start === "string") !== isText,
            );
            if (isMixed || (kind !== undefined && isOther)) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    "expression is invalid: sorts a value into buckets of another kind",
                );
            }

            // compare with the start before
            const { starts } = expression;
            if (starts.some((start, index) => index > 0 && start <= (starts[index - 1] ?? start))) {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    "expression is invalid: buckets need ascending starts",
                );
            }

            // read the kind of the starts
            const started = isText ? "text" : "real";

            return kind === undefined ? undefined : started;
        }
        case "before":
            // read text only
            if (kindOf(expression.of, table, namespace) !== "text") {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    "expression is invalid: reads the text before a separator of a value that is not text",
                );
            }

            return "text";
        case "replace":
            // read text only
            if (kindOf(expression.of, table, namespace) !== "text") {
                throw DatabaseError.of(
                    "QUERY_INVALID",
                    "expression is invalid: replaces text in a value that is not text",
                );
            }

            return "text";
        case "object": {
            // require every field of a known kind
            const kinds = Object.values(expression.fields).map((value) =>
                kindOf(value, table, namespace),
            );

            return kinds.includes(undefined) ? undefined : "json";
        }
        case "case":
            return kindOfCase(expression, table, namespace);
        case "column":
            return kindOfColumn(expression, table);
        case "literal":
            return literalKind(expression.value);
        case "add":
        case "subtract":
        case "multiply":
        case "divide":
            return kindOfArithmetic(expression, table, namespace);
        case "coalesce":
            // take the shared kind, reals over integers
            return sharedKind(expression.values.map((value) => kindOf(value, table, namespace)));
        case "relevance":
            return "integer";
        case "rollup":
            return kindOfRollup(expression, table, namespace);
        case "lookup": {
            // read the related column's kind
            const lookup = requireRelation(namespace.lookup, "looks up", expression.via, table);

            return SCALAR_KINDS[lookup(expression.via, expression.column).definition.kind];
        }
    }
}

/** An expression of one kind. */
type ExpressionOf<Name extends Expression["kind"]> = Extract<Expression, { readonly kind: Name }>;

/** Walk a path's keys through nested objects. */
function evaluatePath(
    expression: ExpressionOf<"path">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    let value = Expression.evaluate(expression.of, row, related);
    for (const key of expression.keys) {
        value = JsonValue.isObject(value) ? (value[key] ?? null) : null;
    }

    return value;
}

/** Read a JSON scalar as text or a number. */
function evaluateScalar(
    expression: ExpressionOf<"scalar">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    const value = Expression.evaluate(expression.of, row, related);
    const isRead = expression.as === "text" ? typeof value === "string" : typeof value === "number";

    return isRead ? value : null;
}

/** Read the start of the bucket a number or a date is in. */
function evaluateBucket(
    expression: ExpressionOf<"bucket">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    // yield a missing value from anything but a value of the starts' kind
    const value = Expression.evaluate(expression.of, row, related);
    const start = expression.starts.findLast(
        (each) =>
            (typeof value === "number" && typeof each === "number" && each <= value) ||
            (typeof value === "string" && typeof each === "string" && each <= value),
    );

    return start ?? null;
}

/** Read the text before a separator's first occurrence. */
function evaluateBefore(
    expression: ExpressionOf<"before">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    // yield a missing value from anything but text
    const value = Expression.evaluate(expression.of, row, related);
    if (typeof value !== "string") {
        return null;
    }
    const index = value.indexOf(expression.separator);

    return index === -1 ? value : value.slice(0, index);
}

/** Replace every occurrence of a text. */
function evaluateReplace(
    expression: ExpressionOf<"replace">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    // yield a missing value from anything but text
    const value = Expression.evaluate(expression.of, row, related);

    return typeof value === "string"
        ? value.replaceAll(expression.search, () => expression.replacement)
        : null;
}

/** Compute an arithmetic expression. */
function evaluateArithmetic(
    expression: ExpressionOf<"add" | "subtract" | "multiply" | "divide">,
    row: Readonly<Record<string, ColumnValue>>,
    related: RelationReader | undefined,
): JsonValue {
    // yield a missing value from a missing or structured operand
    const left = Expression.evaluate(expression.left, row, related);
    const right = Expression.evaluate(expression.right, row, related);
    if (typeof left === "object" || typeof right === "object") {
        return null;
    }

    return arithmetic(expression.kind, Number(left), Number(right));
}

/** Read a lookup's or rollup's value from the resolved related rows. */
function evaluateRelated(
    expression: ExpressionOf<"lookup" | "rollup">,
    related: RelationReader | undefined,
): JsonValue {
    // read the resolved related rows
    if (related === undefined) {
        throw new TypeError(`expression reads '${expression.via}' without related rows`);
    }

    return expression.kind === "lookup"
        ? jsonOf(related.lookup(expression.via, expression.column), expression.column)
        : jsonOf(related.rollup(expression), expression.column ?? expression.via);
}

/** Render a path's keys into JSON. */
function renderPath(expression: ExpressionOf<"path">, table: Table, namespace: Namespace): SQL {
    const of = renderAs(expression.of, "json", table, namespace);
    const keys = expression.keys;

    return dialectSQL({
        sqlite: sql`(${of} -> ${`$${keys.map((key) => `.${JSON.stringify(key)}`).join("")}`})`,
        postgresql: sql`(${of} #> CAST(${`{${keys.map((key) => JSON.stringify(key)).join(",")}}`} AS TEXT[]))`,
    });
}

/** Render an object of keys and JSON values. */
function renderObject(expression: ExpressionOf<"object">, table: Table, namespace: Namespace): SQL {
    // pair each key with its value as JSON
    const pairs = Object.entries(expression.fields).map(([key, value]) => {
        const kind = requireKind(kindOf(value, table, namespace));
        const rendered = renderAs(value, kind === "null" ? "text" : kind, table, namespace);

        return sql`CAST(${key} AS TEXT), ${rendered}`;
    });

    return dialectSQL({
        sqlite: sql`json_object(${sql.join(pairs, sql`, `)})`,
        postgresql: sql`jsonb_build_object(${sql.join(pairs, sql`, `)})`,
    });
}

/** Render a case comparing the value with each listed one. */
function renderCase(
    expression: ExpressionOf<"case">,
    kind: Kind,
    table: Table,
    namespace: Namespace,
): SQL {
    // compare scalars only
    const scalar = requireKind(kindOf(expression.of, table, namespace));
    if (scalar === "json") {
        throw DatabaseError.of(
            "QUERY_INVALID",
            "expression is invalid: JSON compared in a case, so read a scalar from it",
        );
    }

    // compare the value with each listed one by the listed one's kind
    const compared = scalar === "null" ? "text" : scalar;
    const of = renderAs(expression.of, compared, table, namespace);
    const branches = expression.cases.map(
        (entry) =>
            sql` WHEN ${renderAs(Expression.literal(entry.when), compared, table, namespace)} THEN ${renderAs(entry.then, kind, table, namespace)}`,
    );
    const otherwise = renderAs(expression.otherwise, kind, table, namespace);

    return sql`(CASE ${of}${sql.join(branches, sql``)} ELSE ${otherwise} END)`;
}

/** Render a JSON scalar as text or a number. */
function renderScalar(expression: ExpressionOf<"scalar">, table: Table, namespace: Namespace): SQL {
    // read the JSON value's type in each dialect
    const of = renderAs(expression.of, "json", table, namespace);
    const isText = expression.as === "text";
    const value = dialectSQL({
        sqlite: isText
            ? sql`(CASE json_type(${of}) WHEN 'text' THEN (${of} ->> '$') END)`
            : sql`(CASE json_type(${of}) WHEN 'integer' THEN (${of} ->> '$') WHEN 'real' THEN (${of} ->> '$') END)`,
        postgresql: isText
            ? sql`(CASE jsonb_typeof(${of}) WHEN 'string' THEN (${of} #>> '{}') END)`
            : sql`(CASE jsonb_typeof(${of}) WHEN 'number' THEN CAST((${of} #>> '{}') AS DOUBLE PRECISION) END)`,
    });

    return isText ? value : float(value);
}

/** Render the start of the bucket a value is in, comparing the latest start first. */
function renderBucket(expression: ExpressionOf<"bucket">, table: Table, namespace: Namespace): SQL {
    // compare dates as text, in the order of time
    const isText = typeof expression.starts[0] === "string";
    const of = renderAs(expression.of, isText ? "text" : "real", table, namespace);
    const branches = expression.starts.toReversed().map((start) => {
        const value = isText ? sql`CAST(${start} AS TEXT)` : float(sql`${start}`);

        return sql` WHEN ${of} >= ${value} THEN ${value}`;
    });

    return sql`(CASE${sql.join(branches, sql``)} END)`;
}

/** Render the text before a separator's first occurrence. */
function renderBefore(expression: ExpressionOf<"before">, table: Table, namespace: Namespace): SQL {
    const of = renderAs(expression.of, "text", table, namespace);
    const separator = sql`CAST(${expression.separator} AS TEXT)`;

    return dialectSQL({
        sqlite: sql`substr(${of}, 1, instr(${of} || ${separator}, ${separator}) - 1)`,
        postgresql: sql`split_part(${of}, ${separator}, 1)`,
    });
}

/** Render a text with every occurrence of another replaced, alike in both dialects. */
function renderReplace(
    expression: ExpressionOf<"replace">,
    table: Table,
    namespace: Namespace,
): SQL {
    const of = renderAs(expression.of, "text", table, namespace);

    return sql`replace(${of}, CAST(${expression.search} AS TEXT), CAST(${expression.replacement} AS TEXT))`;
}

/** Render a column read by the kind. */
function renderColumn(expression: ExpressionOf<"column">, kind: Kind, table: Table): SQL {
    const column = table[TABLE].column(expression.name);
    // read text and booleans as they are
    if (kind === "text" || kind === "boolean") {
        return sql`${column}`;
    }
    // read JSON as JSON
    else if (kind === "json") {
        return json(sql`${column}`);
    }
    // read numbers as floats
    else {
        return float(sql`${column}`);
    }
}

/** Render a literal typed by the kind. */
function renderLiteral(expression: ExpressionOf<"literal">, kind: Kind): SQL {
    // type text literals as text
    if (kind === "text") {
        return sql`CAST(${expression.value} AS TEXT)`;
    }
    // type boolean literals as each dialect stores them
    else if (kind === "boolean") {
        const { value } = expression;

        return dialectSQL({
            sqlite: sql`CAST(${value === null ? null : Number(value)} AS INTEGER)`,
            postgresql: sql`CAST(${value} AS BOOLEAN)`,
        });
    }
    // type JSON literals as JSON
    else if (kind === "json") {
        return json(sql`${JSON.stringify(expression.value)}`);
    }
    // type numeric literals as floats
    else {
        return float(sql`${expression.value}`);
    }
}

/** Read the kind a case yields. */
function kindOfCase(
    expression: ExpressionOf<"case">,
    table: Table,
    namespace: Namespace,
): Kind | "null" | undefined {
    // compare numbers or text
    const compared = kindOf(expression.of, table, namespace);
    if (compared === "json") {
        throw DatabaseError.of(
            "QUERY_INVALID",
            "expression is invalid: JSON compared in a case, so read a scalar from it",
        );
    } else if (compared === undefined || compared === "boolean") {
        return undefined;
    }

    // take the results' shared kind, reals over integers
    const results = [...expression.cases.map((entry) => entry.then), expression.otherwise];

    return sharedKind(results.map((value) => kindOf(value, table, namespace)));
}

/** Read a known column's kind. */
function kindOfColumn(expression: ExpressionOf<"column">, table: Table): Kind | undefined {
    const column = table[TABLE].columns[expression.name];
    if (column === undefined) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `column '${expression.name}' is invalid: unknown to '${table[TABLE].name}'`,
        );
    }

    return KINDS[column.definition.kind];
}

/** Read the kind an arithmetic expression yields. */
function kindOfArithmetic(
    expression: ExpressionOf<"add" | "subtract" | "multiply" | "divide">,
    table: Table,
    namespace: Namespace,
): Kind | undefined {
    const kinds = new Set([
        kindOf(expression.left, table, namespace),
        kindOf(expression.right, table, namespace),
    ]);
    kinds.delete("null");

    // refuse operands without a numeric kind
    if ([...kinds].some((kind) => kind !== "integer" && kind !== "real")) {
        return undefined;
    }
    // yield reals from a real operand or a division
    else if (kinds.has("real") || expression.kind === "divide") {
        return "real";
    }
    // yield integers otherwise
    else {
        return "integer";
    }
}

/** Take the shared kind of some kinds with reals over integers. */
function sharedKind(kinds: readonly (Kind | "null" | undefined)[]): Kind | "null" | undefined {
    // drop nulls and integers beside reals
    const distinct = new Set(kinds);
    distinct.delete("null");
    if (distinct.has("integer") && distinct.has("real")) {
        distinct.delete("integer");
    }

    return distinct.has(undefined) || distinct.size > 1 ? undefined : ([...distinct][0] ?? "null");
}

/** Rewrite an expression's columns, and the columns a relevance searches. */
function rewrite(
    expression: Expression,
    column: (expression: ExpressionOf<"column">) => Expression,
    columns: (names: readonly string[]) => readonly string[],
): Expression {
    const rewritten = (each: Expression) => rewrite(each, column, columns);
    switch (expression.kind) {
        case "column":
            return column(expression);
        case "add":
        case "subtract":
        case "multiply":
        case "divide":
            return {
                ...expression,
                left: rewritten(expression.left),
                right: rewritten(expression.right),
            };
        case "coalesce":
            return { ...expression, values: expression.values.map(rewritten) };
        case "path":
        case "scalar":
        case "bucket":
        case "before":
        case "replace":
            return { ...expression, of: rewritten(expression.of) };
        case "object":
            return { ...expression, fields: mapValues(expression.fields, rewritten) };
        case "case":
            return {
                ...expression,
                of: rewritten(expression.of),
                cases: expression.cases.map((entry) => ({
                    ...entry,
                    then: rewritten(entry.then),
                })),
                otherwise: rewritten(expression.otherwise),
            };
        case "relevance":
            return { ...expression, columns: columns(expression.columns) };
        case "json":
        case "literal":
        case "lookup":
        case "rollup":
            return expression;
    }
}

/** Read the kind a rollup yields. */
function kindOfRollup(
    expression: ExpressionOf<"rollup">,
    table: Table,
    namespace: Namespace,
): Kind | undefined {
    // count always yields an integer once the namespace resolves rollups
    const rollup = requireRelation(namespace.rollup, "measures", expression.via, table);
    if (expression.function === "count") {
        return "integer";
    }

    // read the measured column
    const { definition } = rollup(expression);
    if (definition === undefined) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `rollup '${expression.function}' of '${expression.via}' is invalid: needs a column`,
        );
    }
    // sum integers only
    else if (expression.function === "sum") {
        if (definition.kind !== "integer") {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `rollup sum of '${expression.via}' is invalid: sums ${definition.kind} values, and sums need integers`,
            );
        }

        return "integer";
    }
    // average numbers to a real
    else if (expression.function === "avg") {
        if (definition.kind !== "integer" && definition.kind !== "real") {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `rollup avg of '${expression.via}' is invalid: averages ${definition.kind} values, and averages need numbers`,
            );
        }

        return "real";
    }

    return SCALAR_KINDS[definition.kind];
}

/** Compute an arithmetic operation, missing for a division by zero. */
function arithmetic(
    operation: "add" | "subtract" | "multiply" | "divide",
    first: number,
    second: number,
): number | null {
    switch (operation) {
        case "add":
            return first + second;
        case "subtract":
            return first - second;
        case "multiply":
            return first * second;
        case "divide":
            return second === 0 ? null : first / second;
    }
}

/** Read the kind a literal yields. */
function literalKind(value: Scalar): Kind | "null" {
    // read numbers as integers or reals
    if (typeof value === "number") {
        return Number.isInteger(value) ? "integer" : "real";
    }
    // read text
    else if (typeof value === "string") {
        return "text";
    }
    // read a missing value
    else if (value === null) {
        return "null";
    }
    // read a boolean
    else {
        return "boolean";
    }
}

/** Mark a value as JSON, so JSON builders embed it as JSON. */
function json(value: SQL): SQL {
    return dialectSQL({
        sqlite: sql`json(${value})`,
        postgresql: sql`CAST(${value} AS JSONB)`,
    });
}

/** Cast a number to a 64-bit float. */
function float(value: SQL): SQL {
    return dialectSQL({
        sqlite: sql`CAST(${value} AS REAL)`,
        postgresql: sql`CAST(${value} AS DOUBLE PRECISION)`,
    });
}

/** Read a column value an expression computes over, narrowed to JSON by its requirements. */
function jsonOf(value: ColumnValue | undefined, name: string): JsonValue {
    if (value instanceof Uint8Array || typeof value === "bigint") {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `column '${name}' is invalid: expressions compute over JSON values`,
        );
    }

    return value ?? null;
}

/** Require an expression of known kinds, which a required expression has. */
function requireKind<Value>(kind: Value | undefined): Value {
    if (kind === undefined) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            "expression is invalid: mixes numbers with other values",
        );
    }

    return kind;
}

/** Require the namespace to read a relation, as the table declares it. */
function requireRelation<Read>(
    read: Read | undefined,
    verb: string,
    via: string,
    table: Table,
): Read {
    if (read === undefined) {
        throw DatabaseError.of(
            "QUERY_INVALID",
            `relation '${via}' of expression '${verb}' is invalid: undeclared by '${table[TABLE].name}'`,
        );
    }

    return read;
}
