import type { ActionContext } from "../declare/template.ts";
import {
    type RelationalQueryBuilder,
    Comparable,
    Condition,
    type ColumnValue,
    Expression,
    JsonKey,
    Namespace,
    Order,
    Predicate,
    type Relation,
    type RelationReader,
    type Row,
    type Scalar,
    type Table,
    TABLE,
} from "@destack/db";
import { present, schema } from "@destack/schema";
import { included, type Item, Node, type Query, Tally } from "@destack/sync";
import { ObjectQuery, Subscription } from "../client/query.ts";
import type { FindResult } from "../query/item.ts";
import { rollupValue } from "../query/list.ts";
import { ObjectCollection, type ObjectClient, ObjectSource } from "../client/collection.ts";
import { ObjectError } from "../error/error.ts";
import type { RelationGraph } from "../query/query.ts";
import type { ObjectType } from "../object/object.ts";
import type { RollupReader, RollupRow } from "./reader.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";
import { Observable } from "../client/observable.ts";
import { ObjectConnectionState } from "../replica/remote.ts";

/** Read a table's rows in a call's view, recording each read. */
export type TableReader = (table: Table) => RelationalQueryBuilder<Table>;

/** An item as a level reads it, before its relations are set. */
type LevelItem = {
    readonly row: Row;
    readonly with: Record<string, Item[]>;
    readonly measures: {};
};

/** Follow queries over a call's view, which stays the same through the call: one read each. */
export class ViewSource implements ObjectSource {
    /** A call's view shows one moment. */
    readonly clock = undefined;
    /** Online: a call's view is whole as it is. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    /** The relations between the object types the queries reach. */
    readonly #relations: RelationGraph;
    /** Read a table's rows in the view. */
    readonly #read: TableReader;
    /** Compute declared rollups elsewhere, absent where the view reads their rows itself. */
    readonly #rollups: RollupReader | undefined;
    /** Refuse a call, as a method's reads change nothing. */
    readonly call: ObjectSource["call"];
    /** Refuse a reading call, as a method reads its home's rows directly. */
    readonly ask: ObjectSource["ask"];
    /** Refuse an upload, as a method's reads send no files. */
    readonly upload: ObjectSource["upload"];

    /** Follow queries of some related object types through a view's table reads. */
    constructor(relations: RelationGraph, read: TableReader, rollups?: RollupReader) {
        // read through the view, refusing every method call
        const { call, ask, upload } = ObjectSource.readOnly("a method's read");
        this.#relations = relations;
        this.#read = read;
        this.#rollups = rollups;
        this.call = call;
        this.ask = ask;
        this.upload = upload;
    }

    /** Read each of some object types in the view, by key, as clients read them over a graph. */
    collections<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        context: () => ActionContext,
    ): ObjectClient<Objects> {
        return ObjectCollection.each(this, objects, context);
    }

    /** Follow a query's objects in the view, which a call reads once. */
    rows(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Subscription<readonly FindResult[]> {
        // read the query's items in every scope
        const compiled = this.#relations.read(object, query, "every");
        const read = () => this.#items(compiled, undefined);
        const items: Subscription<readonly Item[]> = {
            ready: Promise.resolve(),
            read,
            latest: () => undefined,
            listen: () => ViewSource.#refuse(),
            close: async () => {},
        };

        return ObjectQuery.nest(
            items,
            () => compiled,
            query,
            () => this.#relations.objects,
        );
    }

    /** Refuse an aggregate, which a call's reads measure nothing for. */
    results(): never {
        throw ObjectError.of(
            "READ_INVALID",
            "method read is invalid: aggregates unsupported in method reads",
        );
    }

    /** Find a query's items in the view, nested and selected. */
    find(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<readonly FindResult[]> {
        return Subscription.read(this.rows(object, query));
    }

    /** Get the objects in the view a query addresses by reference. */
    get(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<readonly FindResult[]> {
        return Subscription.read(this.rows(object, query));
    }

    /** Compute some of a type's rollups for objects in the view, in the objects' order. */
    async rollups(
        object: ObjectType,
        names: readonly string[],
        ids: readonly string[],
    ): Promise<RollupRow[]> {
        // refuse a name the type does not declare as a rollup
        const unknown = names.find((name) => !Object.hasOwn(object.rollups, name));
        if (unknown !== undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                `rollup '${unknown}' of '${object.name}' is invalid: not declared by the type`,
            );
        }

        // read the objects with these rollups
        const { table, rollups } = object;
        const items = await this.#items(
            {
                table,
                relations: this.#relations.relations,
                scopes: "every",
                extras: Object.fromEntries(
                    names.map((name) => [name, present(rollups[name], `rollup '${name}'`)]),
                ),
            },
            table[TABLE].condition({ id: { in: ids } }),
        );

        // select the values of each object
        const rows = new Map(items.map(({ row }) => [row["id"], row]));

        return ids.map((id) => {
            const row = present(rows.get(id), `object '${id}'`);

            return Object.fromEntries(names.map((name) => [name, rollupValue(row[name])]));
        });
    }

    /** Refuse an aggregate, which a call's reads measure nothing for. */
    measure(): never {
        return this.results();
    }

    /** Refuse a read of permissions, as a method's call decides its own permission. */
    permissions(): never {
        throw ObjectError.of(
            "READ_INVALID",
            "method read is invalid: permissions unsupported in method reads",
        );
    }

    /** Refuse a watch, as a call's view is read once and stands at no log position. */
    static #refuse(): never {
        throw ObjectError.of("READ_INVALID", "method read is invalid: a method reads once");
    }

    /** Read a level's items meeting a condition too, with their computed values and includes. */
    async #items(query: Query, condition: Condition | undefined): Promise<LevelItem[]> {
        // refuse an aggregate, which recorded reads cannot measure
        if (query.aggregate !== undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                "method read is invalid: aggregates unsupported in method reads",
            );
        }
        // refuse a limit by columns, which recorded reads take for all rows
        else if (query.limitBy !== undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                "method read is invalid: limits by columns unsupported in method reads",
            );
        }

        // meet stored conditions in the view, and conditions on computed values in memory after
        const extras = Object.entries(query.extras ?? {});
        const fields = Namespace.fields(query.table, { extras: query.extras ?? {} });
        const order = Order.of(query.orderBy ?? {});
        const names = new Set(extras.map(([name]) => name));
        const { stored, computed } = ViewSource.#split(query.where ?? {}, fields, names);
        const isComputed = computed.length > 0 || ViewSource.#compares(order, names);
        // NOTE #Performance: meeting computed values reads every row meeting the stored conditions
        const records = isComputed
            ? await this.#rows({ table: query.table }, ViewSource.#joined([...stored, condition]))
            : await this.#rows(query, condition);

        // read the type's own rollups where they are computed elsewhere
        const declared = this.#declared(query, extras);
        const rows = await this.#withRollups(query.table, declared, records);

        // measure the relations the other values and the computed conditions read, as clients do
        const formulas = extras.filter(([name]) => !declared.includes(name));
        const reads = formulas.flatMap(([, expression]) => ViewSource.#reads(expression));
        const node =
            reads.length === 0 && computed.length === 0
                ? undefined
                : new Node(query.table[TABLE].sqlName, query, query.scopes);
        const filter =
            node === undefined || computed.length === 0
                ? undefined
                : node.resolve(query.table[TABLE].condition({ AND: computed }));
        const followed = filter === undefined ? [] : Predicate.relations(filter);
        const relations = [...reads, ...followed.map(({ via, where }) => [via, where] as const)];
        const measured =
            node === undefined
                ? new Map<Node, Readonly<Record<string, Scalar>>[]>()
                : await this.#measure(query, node, relations, rows);

        // compute each row's values from its relations' measures
        const resolved = rows.map((row, index) => {
            const related = node?.reader((relation) =>
                present(measured.get(relation)?.[index], `the measures of '${relation.name}'`),
            );

            return { row: ViewSource.#compute(row, formulas, related), related };
        });

        // meet the condition, order and limit computed rows in memory
        const selected = isComputed
            ? ViewSource.#select(query, filter, order, resolved)
            : resolved.map(({ row }) => row);
        const items = selected.map((row): LevelItem => ({ row, with: {}, measures: {} }));

        // include each relation's items
        for (const name of Object.keys(query.with ?? {})) {
            await this.#include(query, name, items);
        }

        return items;
    }

    /** List the values of a level that are its type's own rollups and computed elsewhere. */
    #declared(query: Query, extras: readonly (readonly [string, Expression])[]): string[] {
        if (this.#rollups === undefined) {
            return [];
        }
        const type = this.#relations.objects.find(({ table }) => table === query.table);

        return extras
            .filter(([name, expression]) => type?.rollups[name] === expression)
            .map(([name]) => name);
    }

    /** Add rollups computed elsewhere to their rows, one read for all rows. */
    async #withRollups(
        table: Table,
        names: readonly string[],
        rows: readonly Row[],
    ): Promise<readonly Row[]> {
        // pass rows without such rollups as they are
        if (this.#rollups === undefined || names.length === 0 || rows.length === 0) {
            return rows;
        }

        // join each row's values by position
        const ids = rows.map((row) => schema.string().parse(row["id"]));
        const values = await this.#rollups(table, names, ids);

        return rows.map((row, index) => ({
            ...row,
            ...present(values[index], "the rollups of a row"),
        }));
    }

    /** Read a level's rows meeting its condition and a condition too, ordered and limited. */
    async #rows(
        query: Pick<Query, "table" | "where" | "orderBy" | "limit">,
        condition: Condition | undefined,
    ): Promise<Row[]> {
        // read a first unordered one by one point read where a key names it
        const where = ViewSource.#joined([query.where, condition]);
        const reader = this.#read(query.table);
        const records =
            query.limit === 1 && query.orderBy === undefined
                ? [await reader.findFirst(where === undefined ? {} : { where })].flatMap((row) =>
                      row === undefined ? [] : [row],
                  )
                : await reader.findMany({
                      ...(where === undefined ? {} : { where }),
                      ...(query.orderBy === undefined ? {} : { orderBy: query.orderBy }),
                      ...(query.limit === undefined ? {} : { limit: query.limit }),
                  });

        return records.map((record) => query.table[TABLE].row(record));
    }

    /** Measure each row's related rows of some relations and conditions, one batched read each. */
    async #measure(
        query: Query,
        node: Node,
        relations: readonly Readonly<Parameters<Node["relation"]>>[],
        rows: readonly Row[],
    ): Promise<Map<Node, Readonly<Record<string, Scalar>>[]>> {
        const measured = new Map<Node, Readonly<Record<string, Scalar>>[]>();
        for (const [via, where, columns] of relations) {
            // read a relation's rows once
            const measuring = node.relation(via, where, columns);
            if (measured.has(measuring)) {
                continue;
            }
            const relation = node.schema.get(query.table, via);
            const target = { table: relation.table, scopes: query.scopes, where };
            const related = await this.#relate(via, relation, target, rows);

            // measure each row's related rows
            measured.set(
                measuring,
                related.map((items) =>
                    Tally.of(
                        measuring,
                        items.map((item) => item.row),
                    ).values(),
                ),
            );
        }

        return measured;
    }

    /** Set a relation's items on each item, one batched read per relation. */
    async #include(query: Query, name: string, items: LevelItem[]): Promise<void> {
        const { relation, query: nested } = included(query, name);
        const related = await this.#relate(
            name,
            relation,
            nested,
            items.map((item) => item.row),
        );
        for (const [index, item] of items.entries()) {
            item.with[name] = present(related[index], `the items of relation '${name}'`);
        }
    }

    /** Read each row's related items through a relation, in the rows' order, one batched read. */
    async #relate(
        name: string,
        relation: Relation,
        nested: Query,
        rows: readonly Row[],
    ): Promise<LevelItem[][]> {
        // meet the relation's condition and the nested query's
        const where = ViewSource.#joined([relation.where, nested.where]);
        const target = where === undefined ? nested : { ...nested, where };
        const { on } = relation;

        // join a related column to the row's column
        if (on.kind === "key") {
            const related = await this.#related(
                target,
                on.column,
                ViewSource.#values(rows, on.parent),
            );

            return rows.map((row) => related.get(ViewSource.#key(row[on.parent])) ?? []);
        }
        // join through a join table's rows
        else if (on.kind === "junction") {
            const values = ViewSource.#values(rows, on.from.key);
            const joins = await this.#read(on.table).findMany({
                where: on.table[TABLE].compare(on.from.column, { in: values }),
            });
            const related = await this.#related(
                target,
                on.to.key,
                ViewSource.#values(joins, on.to.column),
            );

            return rows.map((row) => {
                const key = ViewSource.#key(row[on.from.key]);

                return joins
                    .filter((join) => ViewSource.#key(join[on.from.column]) === key)
                    .flatMap((join) => related.get(ViewSource.#key(join[on.to.column])) ?? []);
            });
        }
        // refuse a tree's walk, which recorded reads cannot follow
        else {
            throw ObjectError.of(
                "READ_INVALID",
                `tree relation '${name}' is invalid: unsupported in method reads`,
            );
        }
    }

    /** Read the related items of some key values, grouped by value: per value when limited. */
    async #related(
        query: Query,
        column: string,
        values: readonly Comparable[],
    ): Promise<Map<string, LevelItem[]>> {
        // read every value's items at once, or each value's own first items under a limit
        const definition = query.table[TABLE];
        const reads =
            query.limit === undefined
                ? [await this.#items(query, definition.compare(column, { in: values }))]
                : await Promise.all(
                      values.map((value) => this.#items(query, definition.compare(column, value))),
                  );

        return Map.groupBy(reads.flat(), (item) => ViewSource.#key(item.row[column]));
    }

    /** Split a condition's conjuncts into those on stored fields and those on computed values. */
    static #split(
        where: Condition,
        fields: ReadonlySet<string>,
        names: ReadonlySet<string>,
    ): { readonly stored: Condition[]; readonly computed: Condition[] } {
        const conjuncts = Object.entries(where).map(([key, value]): Condition => ({
            [key]: value,
        }));
        const isComputed = (conjunct: Condition) =>
            [...Predicate.fields(Condition.resolve(conjunct, fields))].some((name) =>
                ViewSource.#isComputed(name, names),
            );

        return {
            stored: conjuncts.filter((conjunct) => !isComputed(conjunct)),
            computed: conjuncts.filter(isComputed),
        };
    }

    /** Decide whether an order sorts by computed values. */
    static #compares(order: Order, names: ReadonlySet<string>): boolean {
        return order.some((key) => ViewSource.#isComputed(key.column, names));
    }

    /** Decide whether a field is one of some computed values or a JSON key inside one. */
    static #isComputed(field: string, computed: ReadonlySet<string>): boolean {
        return computed.has(JsonKey.split(field)?.column ?? field);
    }

    /** List what an expression's lookups and rollups read. */
    static #reads(expression: Expression): Parameters<Node["relation"]>[] {
        return [
            ...Expression.lookups(expression).map(
                ({ via, column }): Parameters<Node["relation"]> => [via, {}, [column]],
            ),
            ...Expression.rollups(expression).map((rollup): Parameters<Node["relation"]> => [
                rollup.via,
                rollup.where,
                Expression.rollupColumns(rollup),
            ]),
        ];
    }

    /** Compute a row's values from its relations' rows. */
    static #compute(
        row: Row,
        formulas: readonly (readonly [string, Expression])[],
        related: RelationReader | undefined,
    ): Row {
        // pass a row computing nothing as it is
        if (formulas.length === 0) {
            return row;
        }

        // compute each value from the stored row
        const values: Record<string, ColumnValue> = { ...row };
        for (const [name, expression] of formulas) {
            values[name] = Expression.evaluate(expression, row, related);
        }

        return values;
    }

    /** Meet a condition on computed values, then order and limit rows by them. */
    static #select(
        query: Query,
        predicate: Predicate | undefined,
        order: Order,
        resolved: readonly { readonly row: Row; readonly related: RelationReader | undefined }[],
    ): Row[] {
        // meet any condition, counting each relation's rows for an exists
        const table = query.table[TABLE];
        const match =
            predicate === undefined ? undefined : Predicate.compile(predicate, query.table);
        const meeting = resolved
            .filter(
                ({ row, related }) =>
                    match === undefined ||
                    match({
                        field: (name) => JsonKey.read(row, name),
                        placeholder: Predicate.unbound,
                        search: (words) => table.requireFullText().matches(row, words),
                        exists: (via, where) =>
                            present(related, "a row's relations").rollup({
                                kind: "rollup",
                                function: "count",
                                via,
                                where,
                            }) !== 0,
                    }) === true,
            )
            .map(({ row }) => row);

        // order and limit the rows met, by their keys last
        const complete = Order.complete(order, query.table);
        const ordered = meeting.toSorted((left, right) =>
            Order.compare(complete, query.table, left, right),
        );

        return query.limit === undefined ? ordered : ordered.slice(0, query.limit);
    }

    /** List the distinct key values of a column among rows, leaving out null ones. */
    static #values(
        rows: readonly Readonly<Record<string, unknown>>[],
        column: string,
    ): Comparable[] {
        const values = rows.flatMap((row) => {
            const value = row[column];

            return value === null ? [] : [Comparable.parse(value)];
        });

        return [...new Map(values.map((value) => [ViewSource.#key(value), value])).values()];
    }

    /** Read the key of a column value, comparing values of any scalar type alike. */
    static #key(value: unknown): string {
        return JSON.stringify(value);
    }

    /** Meet the present conditions, none for none. */
    static #joined(conditions: readonly (Condition | undefined)[]): Condition | undefined {
        const given = conditions.filter((condition) => condition !== undefined);

        return given.length <= 1 ? given[0] : { AND: given };
    }
}
