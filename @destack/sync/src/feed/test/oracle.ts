import {
    FindOptions,
    Key,
    TABLE,
    type Table,
    Condition,
    Namespace,
    Order,
    Predicate,
    type Match,
    Scalar,
    type RelationRollup,
    Expression,
    type Row,
    type ColumnValue,
    type Path,
    type Relation,
    Relations,
    type RollupEnd,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import type { Measure } from "../../query/aggregate.ts";
import type { QuerySelection, Query } from "../../query/query.ts";
import { canonicalize, nth } from "@destack/schema";
import type { ConditionAudience } from "./audience.ts";

/** A level of a query the oracle evaluates: the root's rows, or a relation's rows under options. */
interface Level extends QuerySelection, Pick<Query, "limitBy"> {
    /** The level's table. */
    readonly table: Table;
    /** How the level's rows join the rows above, absent for a root. */
    readonly on?: Path;
}

/** The compiled condition of each query or include level, compiled once. */
const MATCHES = new WeakMap<Level, Match>();

/** What a subscriber should have. */
export interface SubscriberState {
    /** The rows, by table and key. */
    readonly rows: Map<string, Record<string, unknown>>;
    /** The aggregate groups, by query name and group. */
    readonly results: Map<string, Record<string, Scalar>>;
}

/** Evaluate queries in memory over every row of their tables. */
export async function evaluate(
    database: DatabaseConnection,
    queries: Readonly<Record<string, Query>>,
    audience: ConditionAudience,
): Promise<SubscriberState> {
    // select each query's rows and groups
    const tables = await rowsOf(database, queries);
    const contents: SubscriberState = { rows: new Map(), results: new Map() };
    for (const [name, query] of Object.entries(queries)) {
        const relations = query.relations ?? new Relations();
        const evaluation = { relations, tables, audience, contents };
        select(name, query, query.scopes, tables.all(query.table), undefined, evaluation);
    }

    return contents;
}

/** Evaluate one query in memory: its rows in order with their computed values, or its groups. */
export async function evaluateOnce(
    database: DatabaseConnection,
    query: Query,
    audience: ConditionAudience,
): Promise<{ readonly rows: readonly Row[]; readonly results: SubscriberState["results"] }> {
    // select its rows from every row of its tables
    const tables = await rowsOf(database, { query });
    const contents: SubscriberState = { rows: new Map(), results: new Map() };
    const relations = query.relations ?? new Relations();
    const evaluation = { relations, tables, audience, contents };
    const candidates = tables.all(query.table);
    const rows = select("query", query, query.scopes, candidates, undefined, evaluation);

    return { rows, results: contents.results };
}

/** Read every row of the tables some queries read. */
async function rowsOf(
    database: DatabaseConnection,
    queries: Readonly<Record<string, Query>>,
): Promise<Rows> {
    // read each table once
    const read = new Map<Table, Row[]>();
    for (const table of new Set(
        Object.values(queries).flatMap((query) =>
            tablesOf(query, query.relations ?? new Relations()),
        ),
    )) {
        read.set(table, await database.select().from(table));
    }

    return new Rows(read);
}

/** Build the name of a group of an aggregate query, as a replica does. */
export function groupName(query: string, group: Readonly<Record<string, unknown>>): string {
    return JSON.stringify(query) + canonicalize(group);
}

/** What the oracle reads rows of and writes what a subscriber should have into. */
interface Evaluation {
    /** The query's relations. */
    readonly relations: Relations;
    /** Every row of each table. */
    readonly tables: Rows;
    /** Who reads, deciding visible rows and hidden columns. */
    readonly audience: ConditionAudience;
    /** What the subscriber should have. */
    readonly contents: SubscriberState;
}

/** Select the rows of a query or include and what they include. */
function select(
    name: string,
    query: Level,
    scopes: Query["scopes"],
    candidates: readonly Row[],
    partition: { readonly name: string; readonly value: ColumnValue } | undefined,
    evaluation: Evaluation,
): Row[] {
    // take the visible matching rows with their values
    const table = query.table;
    const rows = candidates
        .map((row) => withExtras(query, row, scopes, evaluation))
        .filter(
            (row) =>
                inScopes(scopes, row["scope"]) &&
                evaluation.audience.isVisible(table, row) &&
                meets(
                    query,
                    evaluation.relations,
                    row,
                    scopes,
                    evaluation.tables,
                    evaluation.audience,
                ),
        );

    // measure the groups of an aggregate
    if (query.aggregate !== undefined) {
        aggregate(name, query, query.aggregate, rows, partition, evaluation.contents);

        return [];
    }

    // select the first rows with hidden columns concealed, measure their relations and select their includes
    const order = Order.complete(Order.of(query.orderBy ?? {}), table);
    const sorted = rows.toSorted((left, right) => Order.compare(order, table, left, right));
    const { limit, limitBy = [] } = query;
    const groups = Map.groupBy(sorted, (row) =>
        JSON.stringify(limitBy.map((column) => row[column])),
    );
    const first = new Set([...groups.values()].flatMap((group) => group.slice(0, limit)));
    const selected = sorted.filter((row) => first.has(row));
    for (const row of selected) {
        retain(table, row, evaluation);
    }
    measureRelations(query, selected, scopes, evaluation);
    selectIncludes(name, query, selected, scopes, evaluation);

    return selected;
}

/** Add a query's computed values to one of its rows. */
function withExtras(query: Level, row: Row, scopes: Query["scopes"], evaluation: Evaluation): Row {
    // evaluate each computed value over the row and its related rows
    const { relations, tables, audience } = evaluation;
    const related = (via: string, where: Condition, columns: readonly string[]) =>
        relatedOf(query, relations, { via, where, columns }, row, scopes, tables, audience);
    const extras = Object.entries(query.extras ?? {}).map(
        ([property, expression]): [string, ColumnValue] => [
            property,
            Expression.evaluate(expression, row, {
                lookup: (via, column) => related(via, {}, [column])[0]?.[column] ?? null,
                rollup: (rollup) =>
                    rolledUp(
                        rollup,
                        related(rollup.via, rollup.where, Expression.rollupColumns(rollup)),
                        relationOf(query, relations, rollup.via, rollup.where).table,
                    ),
            }),
        ],
    );

    return { ...row, ...Object.fromEntries(extras) };
}

/** Measure an aggregate query's groups of rows, the partition's value grouping them first. */
function aggregate(
    name: string,
    query: Level,
    aggregation: NonNullable<Level["aggregate"]>,
    rows: readonly Row[],
    partition: { readonly name: string; readonly value: ColumnValue } | undefined,
    contents: SubscriberState,
): void {
    // group the rows by the partition and the grouped columns
    const table = query.table;
    const grouping = aggregation.groupBy ?? [];
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
        const values: (readonly [string, ColumnValue])[] = [
            ...(partition === undefined ? [] : [[partition.name, partition.value] as const]),
            ...grouping.map((column): [string, ColumnValue] => [
                column,
                json(table, column, row[column]),
            ]),
        ];
        const group = groupName(name, Object.fromEntries(values));
        groups.set(group, [...(groups.get(group) ?? []), row]);
    }

    // measure each group
    for (const [group, members] of groups) {
        const measuredValues = Object.entries(aggregation.values).map(
            ([measure, entry]): [string, Scalar] => [measure, measured(table, entry, members)],
        );
        contents.results.set(group, Object.fromEntries(measuredValues));
    }
}

/** Store a selected row with its hidden columns concealed. */
function retain(
    table: Table,
    row: Row,
    evaluation: Pick<Evaluation, "audience" | "contents">,
): void {
    const hidden = evaluation.audience.hidden(table, row);
    evaluation.contents.rows.set(Key.name(table, row), {
        ...table[TABLE].encode(loggedOf(table, row)),
        ...Object.fromEntries(hidden.map((column) => [column, null])),
    });
}

/** Measure each selected row's relations a query's computed values roll up. */
function measureRelations(
    query: Level,
    selected: readonly Row[],
    scopes: Query["scopes"],
    evaluation: Evaluation,
): void {
    const { relations, tables, audience, contents } = evaluation;
    for (const { via, where, columns, values } of measures(query)) {
        // partition the measures by the related column
        const relation = relationOf(query, relations, via, where);
        const path = relation.on;
        if (path.kind !== "key" && path.kind !== "junction") {
            throw new TypeError(`relation '${via}' follows a ${path.kind} path`);
        }
        const [partitionColumn, column] =
            path.kind === "key" ? [path.column, path.parent] : [path.from.column, path.from.key];

        // measure each selected row's related rows
        for (const row of selected) {
            const read = { via, where, columns };
            const related = relatedOf(query, relations, read, row, scopes, tables, audience);
            if (related.length > 0) {
                const identity = canonicalize([scopes, where, values]);
                const relationName = `${query.table[TABLE].sqlName}?${via}${identity}`;
                const group = groupName(relationName, {
                    [partitionColumn]: json(query.table, column, row[column]),
                });
                const measuredValues = Object.entries(values).map(
                    ([measure, entry]): [string, Scalar] => [
                        measure,
                        measured(relation.table, entry, related),
                    ],
                );
                contents.results.set(group, Object.fromEntries(measuredValues));
            }
        }
    }
}

/** Select each include of a query per selected row, with join rows and tree include chains. */
function selectIncludes(
    name: string,
    query: Level,
    selected: readonly Row[],
    scopes: Query["scopes"],
    evaluation: Evaluation,
): void {
    const table = query.table;
    for (const [child, selection] of FindOptions.includes(query)) {
        const include = includeOf(evaluation.relations.get(table, child), selection);
        for (const row of selected) {
            // take the join rows of a junction include
            const traversed = traverse(
                include,
                table,
                row,
                scopes,
                evaluation.tables,
                evaluation.audience,
            );
            const path = include.on;
            for (const join of traversed.joins) {
                if (path.kind !== "junction") {
                    throw new TypeError(`include '${child}' joins rows without a join table`);
                }
                evaluation.contents.rows.set(
                    Key.name(path.table, join),
                    path.table[TABLE].encode(loggedOf(path.table, join)),
                );
            }

            // select the included rows, and the chains of a limited or filtered tree include
            const members = select(
                `${name}.${child}`,
                include,
                scopesOf(path, scopes),
                traversed.rows,
                traversed.partition,
                evaluation,
            );
            retainChains(table, include, row, members, scopes, evaluation);
        }
    }
}

/** Store the rows between a table row and each member of its limited or filtered tree include. */
function retainChains(
    table: Table,
    include: Level & { readonly on: Path },
    row: Row,
    members: readonly Row[],
    scopes: Query["scopes"],
    evaluation: Evaluation,
): void {
    // skip an include that is not a limited or filtered tree
    const path = include.on;
    const isChained =
        (path.kind === "descendants" || path.kind === "ancestors") &&
        (include.limit !== undefined || include.where !== undefined);
    if (!isChained) {
        return;
    }

    // store each visible row strictly between the row and a member
    for (const member of members) {
        const [lower, upper] = path.kind === "descendants" ? [member, row] : [row, member];
        for (const between of chain(
            table,
            path.column,
            lower,
            upper,
            scopes,
            evaluation.tables,
            evaluation.audience,
        )) {
            retain(table, between, evaluation);
        }
    }
}

/** Read the visible rows strictly between a lower row and an upper one. */
function chain(
    table: Table,
    column: string,
    lower: Row,
    upper: Row,
    scopes: Query["scopes"],
    tables: Rows,
    audience: ConditionAudience,
): Row[] {
    // walk up, guarding against cycles
    const key = nth(table[TABLE].key, 0);
    const rows: Row[] = [];
    const seen = new Set<unknown>([lower[key]]);
    let current = lower;
    for (;;) {
        // stop at the upper row, a cycle or an impassable row
        const parentKey = current[column];
        if (parentKey === null || parentKey === undefined || seen.has(parentKey)) {
            return [];
        } else if (Order.values(parentKey, upper[key]) === 0) {
            return rows;
        }
        const parent = tables
            .where(table, key, parentKey)
            .find(
                (entry) =>
                    Order.values(entry[key], parentKey) === 0 &&
                    inScopes(scopes, entry["scope"]) &&
                    audience.isVisible(table, entry),
            );
        if (parent === undefined) {
            return [];
        }
        seen.add(parentKey);
        rows.push(parent);
        current = parent;
    }
}

/** Decide whether a row meets a query's condition. */
function meets(
    query: Level,
    relations: Relations,
    row: Row,
    scopes: Query["scopes"],
    tables: Rows,
    audience: ConditionAudience,
): boolean {
    // decide the columns and relations
    if (query.where === undefined) {
        return true;
    }
    const exists = (via: string, where: Condition) => {
        // find the related rows in the relation's scopes
        const include = relationOf(query, relations, via, where);
        const scope = "scope";
        const nested = scopesOf(include.on, scopes);
        const permission = permissionOf(include, [], audience);

        return traverse(include, query.table, row, scopes, tables, audience).rows.some(
            (related) =>
                inScopes(nested, related[scope]) &&
                audience.isVisible(include.table, related, permission) &&
                meets(include, relations, related, nested, tables, audience),
        );
    };

    // decide the condition against the query's columns and computed values, compiled once per level
    let match = MATCHES.get(query);
    if (match === undefined) {
        const fields = Namespace.fields(query.table, { extras: query.extras ?? {} });
        match = Predicate.compile(Condition.resolve(query.where, fields), query.table);
        MATCHES.set(query, match);
    }

    return (
        match({
            field: (name) => row[name],
            placeholder: () => null,
            exists,
            search: (words) => query.table[TABLE].requireFullText().matches(row, words),
        }) === true
    );
}

/** Read the permission guarding what an include, its condition and some measures read. */
function permissionOf(
    include: Level & { readonly on: Path },
    columns: readonly string[],
    audience: ConditionAudience,
): string | undefined {
    // read the column the path joins by, but a tree's
    const path = include.on;
    const joined =
        path.kind === "key" ? [path.column] : path.kind === "junction" ? [path.to.key] : [];
    const where = Condition.resolve(include.where ?? {}, Namespace.fields(include.table));

    return audience.guards(include.table, [...joined, ...Predicate.fields(where), ...columns])[0];
}

/** Read a row's visible related rows that meet a condition. */
function relatedOf(
    query: Level,
    relations: Relations,
    read: { readonly via: string; readonly where: Condition; readonly columns: readonly string[] },
    row: Row,
    scopes: Query["scopes"],
    tables: Rows,
    audience: ConditionAudience,
): Row[] {
    // find the related rows in the relation's scopes
    const { via, where, columns } = read;
    const include = relationOf(query, relations, via, where);
    const scope = "scope";
    const nested = scopesOf(include.on, scopes);
    const permission = permissionOf(include, columns, audience);

    return traverse(include, query.table, row, scopes, tables, audience).rows.filter(
        (related) =>
            inScopes(nested, related[scope]) &&
            audience.isVisible(include.table, related, permission) &&
            meets(include, relations, related, nested, tables, audience),
    );
}

/** Read the scopes an include's rows live in: every scope for rows joined by their scope column. */
function scopesOf(path: Path, scopes: Query["scopes"]): Query["scopes"] {
    return path.kind === "key" && path.column === "scope" ? "every" : scopes;
}

/** Decide whether a scope is among some scopes. */
function inScopes(scopes: Query["scopes"], scope: unknown): boolean {
    return scopes === "every" || (typeof scope === "string" && scopes.includes(scope));
}

/** Measure rows by a rollup. */
function rolledUp(rollup: RelationRollup, rows: readonly Row[], table: Table): ColumnValue {
    // take the value of the first or last row
    if (rollup.function === "first" || rollup.function === "last") {
        const end = endOf(rows, rollup.function, rollup.by, table);

        return end === undefined ? null : (end[rollup.column] ?? null);
    }

    // count every row
    const { function: measure, column } = rollup;
    if (measure === "count") {
        return rows.length;
    } else if (column === undefined) {
        throw new TypeError(`rollup '${measure}' has no column`);
    }

    // add up or take the extreme of the present values
    const values = rows
        .map((row) => row[column])
        .filter((value) => value !== null && value !== undefined);
    if (values.length === 0) {
        return null;
    } else if (measure === "sum" || measure === "avg") {
        const total = values.reduce<number>((sum, value) => sum + Number(value), 0);

        return measure === "sum" ? total : total / values.length;
    }
    const sorted = values.toSorted((left, right) => Order.compareValues(left, right));

    return nth(sorted, measure === "min" ? 0 : sorted.length - 1);
}

/** Read a level's relation under a condition as an include. */
function relationOf(
    query: Level,
    relations: Relations,
    via: string,
    where: Condition,
): Level & { readonly on: Path } {
    return includeOf(relations.get(query.table, via), { where });
}

/** Read a relation's rows under options as an include, meeting the relation's condition too. */
function includeOf(relation: Relation, options: QuerySelection): Level & { readonly on: Path } {
    const where =
        relation.where === undefined || options.where === undefined
            ? (relation.where ?? options.where)
            : { AND: [relation.where, options.where] };

    return {
        ...options,
        table: relation.table,
        on: relation.on,
        ...(where === undefined ? {} : { where }),
    };
}

/** List the measures of each relation, condition and columns a query reads. */
function measures(query: Level): {
    readonly via: string;
    readonly where: Condition;
    readonly columns: readonly string[];
    readonly values: Record<string, Measure>;
}[] {
    // count each relation and condition's rows
    const found = new Map<
        string,
        {
            via: string;
            where: Condition;
            columns: readonly string[];
            values: Record<string, Measure>;
        }
    >();
    const use = (
        via: string,
        where: Condition,
        columns: readonly string[],
        measure?: Exclude<Measure, { readonly function: "count" }>,
    ) => {
        // add the measures a use reads
        const suffix = canonicalize([where, columns]);
        const entry = found.get(`${via}${suffix}`) ?? {
            via,
            where,
            columns,
            values: { count: { function: "count" } },
        };
        found.set(`${via}${suffix}`, entry);
        if (measure !== undefined) {
            const measuredColumns =
                measure.function === "first" || measure.function === "last"
                    ? [measure.column, measure.by]
                    : [measure.column];
            entry.values[`${measure.function}(${measuredColumns.join(", ")})`] = measure;
        }
    };
    const fields = Namespace.fields(query.table, { extras: query.extras ?? {} });
    for (const { via, where } of Predicate.relations(
        Condition.resolve(query.where ?? {}, fields),
    )) {
        use(via, where, []);
    }
    for (const expression of Object.values(query.extras ?? {})) {
        for (const { via, column } of Expression.lookups(expression)) {
            use(via, {}, [column], { function: "min", column });
        }
        for (const rollup of rollupsOf(expression)) {
            // count the related rows or measure a column of them
            const column = rollup.column;
            const columns = Expression.rollupColumns(rollup);
            if (rollup.function === "count") {
                use(rollup.via, rollup.where, columns);
            } else if (column === undefined) {
                throw new TypeError(
                    `rollup '${rollup.function}' over '${rollup.via}' has no column`,
                );
            } else if (rollup.function === "first" || rollup.function === "last") {
                const { by } = rollup;
                const extreme = rollup.function === "last" ? "max" : "min";
                use(rollup.via, rollup.where, columns, { function: rollup.function, column, by });
                use(rollup.via, rollup.where, columns, { function: extreme, column: by });
            } else {
                use(rollup.via, rollup.where, columns, { function: rollup.function, column });
            }
        }
    }

    return [...found.values()];
}

/** List the rollups an expression has. */
function rollupsOf(expression: Expression): Extract<Expression, { readonly kind: "rollup" }>[] {
    // take a rollup itself
    if (expression.kind === "rollup") {
        return [expression];
    }
    // read both operands of arithmetic
    else if (
        expression.kind === "add" ||
        expression.kind === "subtract" ||
        expression.kind === "multiply" ||
        expression.kind === "divide"
    ) {
        return [...rollupsOf(expression.left), ...rollupsOf(expression.right)];
    }
    // read each coalesced value
    else if (expression.kind === "coalesce") {
        return expression.values.flatMap(rollupsOf);
    }
    // find none in any other expression
    else {
        return [];
    }
}

/** Read the rows a tree path finds from a row: descendants level by level, or ancestors. */
function treeOf(
    path: Extract<Path, { readonly kind: "descendants" | "ancestors" }>,
    table: Table,
    parent: Row,
    passes: (row: Row) => boolean,
    tables: Rows,
): Row[] {
    // find the key, guarding against cycles
    const key = keyColumnOf(table);
    const tree: Row[] = [];
    const seen = new Set<unknown>([parent[key]]);

    // walk down level by level
    if (path.kind === "descendants") {
        let level = [parent];
        while (level.length > 0) {
            level = level.flatMap((holder) =>
                tables
                    .where(table, path.column, holder[key])
                    .filter((row) => passes(row) && !seen.has(row[key])),
            );
            for (const row of level) {
                seen.add(row[key]);
            }
            tree.push(...level);
        }
    }
    // walk up to the root
    else {
        let current: Row | undefined = parent;
        while (current !== undefined) {
            const parentKey: ColumnValue | undefined = current[path.column];
            current = seen.has(parentKey)
                ? undefined
                : tables.where(table, key, parentKey).find((row) => passes(row));
            if (current !== undefined) {
                seen.add(current[key]);
                tree.push(current);
            }
        }
    }

    return tree;
}

/** Read the rows an include's path joins to one parent row. */
function traverse(
    include: Level & { readonly on: Path },
    table: Table,
    parent: Row,
    scopes: Query["scopes"],
    tables: Rows,
    audience: ConditionAudience,
): {
    readonly rows: Row[];
    readonly joins: Row[];
    readonly partition: { readonly name: string; readonly value: ColumnValue };
} {
    // pass only through visible rows of the scopes
    const path = include.on;
    const passes = (through: Table, row: Row, permission?: string) =>
        inScopes(scopes, row["scope"]) && audience.isVisible(through, row, permission);
    // join a column to the parent row's
    if (path.kind === "key") {
        return {
            rows: tables.where(include.table, path.column, parent[path.parent]),
            joins: [],
            partition: { name: path.column, value: json(table, path.parent, parent[path.parent]) },
        };
    }
    // join through the join rows referencing the parent row
    else if (path.kind === "junction") {
        const [linked] = audience.guards(path.table, [path.from.column, path.to.column]);
        const joins = tables
            .where(path.table, path.from.column, parent[path.from.key])
            .filter((join) => passes(path.table, join, linked));
        const joined = new Map<string, Row>();
        for (const join of joins) {
            for (const row of tables.where(include.table, path.to.key, join[path.to.column])) {
                joined.set(Key.name(include.table, row), row);
            }
        }

        return {
            rows: [...joined.values()],
            joins,
            partition: {
                name: path.from.column,
                value: json(table, path.from.key, parent[path.from.key]),
            },
        };
    }

    // follow the parent column down or up the tree
    const tree = treeOf(path, table, parent, (row) => passes(table, row), tables);
    const key = keyColumnOf(table);

    return {
        rows: tree,
        joins: [],
        partition: {
            name: path.kind === "descendants" ? "ancestor" : "descendant",
            value: json(table, key, parent[key]),
        },
    };
}

/** Find the first or last row by an order column, then the key. */
function endOf(rows: readonly Row[], end: RollupEnd, by: string, table: Table): Row | undefined {
    // compare by the order column, then the key
    const columns = [by, ...table[TABLE].key];
    const direction = end === "last" ? "desc" : "asc";
    const order = (left: Row, right: Row) =>
        columns
            .map((column) =>
                Order.compareValues(left[column] ?? null, right[column] ?? null, direction),
            )
            .find((compared) => compared !== 0) ?? 0;

    // take the row at the end
    const sorted = rows.toSorted(order);

    return sorted[0];
}

/** Find a table's first key column. */
function keyColumnOf(table: Table): string {
    const key = Object.keys(table[TABLE].columns).find((column) =>
        table[TABLE].key.includes(column),
    );
    if (key === undefined) {
        throw new TypeError(`'${table[TABLE].name}' has no key column`);
    }

    return key;
}

/** Measure one group's rows in JSON form. */
function measured(table: Table, measure: Measure, rows: readonly Row[]): Scalar {
    // count rows
    if (measure.function === "count") {
        return rows.length;
    }
    // take the value of the first or last row
    else if (measure.function === "first" || measure.function === "last") {
        const end = endOf(rows, measure.function, measure.by, table);

        return Scalar.parse(json(table, measure.column, end?.[measure.column] ?? null));
    }

    // measure the present values
    const column = measure.column;
    const values = rows
        .map((row) => row[column])
        .filter((value) => value !== null && value !== undefined);
    if (values.length === 0) {
        return null;
    }
    const sum = exactSum(values.map(Number));
    const direction = measure.function === "min" ? -1 : 1;
    const extreme = values.reduce((best, value) =>
        Math.sign(Order.compareValues(value, best)) === direction ? value : best,
    );

    // sum, average or take the extreme
    if (measure.function === "sum") {
        return Scalar.parse(json(table, column, sum));
    } else if (measure.function === "avg") {
        return sum / values.length;
    } else {
        return Scalar.parse(json(table, column, extreme));
    }
}

/** Take a row's logged columns for pages. */
function loggedOf(table: Table, row: Row): Row {
    return Object.fromEntries(
        Object.keys(table[TABLE].logged).flatMap((name) => {
            const value = row[name];

            return value === undefined ? [] : [[name, value]];
        }),
    );
}

/** Every row of the evaluated tables, with lazy column indexes. */
class Rows {
    /** The rows, by table. */
    readonly #rows: ReadonlyMap<Table, Row[]>;
    /** The rows by column value, by table and column. */
    readonly #indexes = new Map<Table, Map<string, Map<string, Row[]>>>();

    /** Store every row of some tables. */
    constructor(rows: ReadonlyMap<Table, Row[]>) {
        this.#rows = rows;
    }

    /** Read every row of a table. */
    all(table: Table): Row[] {
        const rows = this.#rows.get(table);
        if (rows === undefined) {
            throw new TypeError(`'${table[TABLE].name}' was not read`);
        }

        return rows;
    }

    /** Read the rows of a table whose column has a value. */
    where(table: Table, column: string, value: ColumnValue | undefined): Row[] {
        // index the column once
        const byColumn = this.#indexes.get(table) ?? new Map<string, Map<string, Row[]>>();
        this.#indexes.set(table, byColumn);
        let index = byColumn.get(column);
        if (index === undefined) {
            index = new Map();
            for (const row of this.all(table)) {
                const name = JSON.stringify(json(table, column, row[column]));
                const rows = index.get(name);
                if (rows === undefined) {
                    index.set(name, [row]);
                } else {
                    rows.push(row);
                }
            }
            byColumn.set(column, index);
        }

        return value === null || value === undefined
            ? []
            : (index.get(JSON.stringify(json(table, column, value))) ?? []);
    }
}

/** List the tables a query reads: the query's, its includes', and its followed relations'. */
function tablesOf(query: Level, relations: Relations): Table[] {
    return [
        query.table,
        ...(query.on?.kind === "junction" ? [query.on.table] : []),
        ...FindOptions.includes(query).flatMap(([child, selected]) =>
            tablesOf(includeOf(relations.get(query.table, child), selected), relations),
        ),
        ...measures(query).flatMap(({ via, where }) =>
            tablesOf(relationOf(query, relations, via, where), relations),
        ),
    ];
}

/** Write a column value in JSON form. */
function json(table: Table, column: string, value: ColumnValue | undefined): ColumnValue {
    // write a missing value as null and a computed one without negative zero
    const definition = table[TABLE].columns[column]?.definition;
    if (value === null || value === undefined) {
        return null;
    } else if (definition === undefined) {
        return value === 0 ? 0 : value;
    } else {
        return definition.toJson(value);
    }
}

/** The smallest subnormal's exponent. */
const SCALE = 1074n;

/** Add numbers exactly and round the sum half to even once. */
function exactSum(values: readonly number[]): number {
    // add the values as scaled integers
    let scaled = 0n;
    for (const value of values) {
        const [mantissa, exponent] = decompose(value);
        scaled += mantissa << (exponent + SCALE);
    }
    const sign = scaled < 0n ? -1 : 1;
    const magnitude = scaled < 0n ? -scaled : scaled;

    // round to 53 significant bits, half to even
    const bits = magnitude.toString(2).length;
    const dropped = BigInt(Math.max(0, bits - 53));
    let rounded = magnitude >> dropped;
    const remainder = magnitude - (rounded << dropped);
    const half = dropped === 0n ? 0n : 1n << (dropped - 1n);
    if (dropped > 0n && (remainder > half || (remainder === half && (rounded & 1n) === 1n))) {
        rounded += 1n;
    }

    return sign * Number(rounded) * 2 ** (Number(dropped) - Number(SCALE));
}

/** Split a finite number into an integer mantissa and a power of two. */
function decompose(value: number): [bigint, bigint] {
    // read the IEEE 754 fields
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    const bits = view.getBigUint64(0);
    const sign = bits >> 63n === 1n ? -1n : 1n;
    const exponent = (bits >> 52n) & 0x7ffn;
    const fraction = bits & 0xfffffffffffffn;

    // read subnormals without the implicit bit
    return exponent === 0n
        ? [sign * fraction, -SCALE]
        : [sign * (fraction | (1n << 52n)), exponent - 1075n];
}
