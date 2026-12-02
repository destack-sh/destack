import {
    type RelationalQueryBuilder,
    Comparable,
    type Condition,
    type Row,
    type Table,
    TABLE,
} from "@destack/db";
import { waitAborted } from "@destack/environment";
import { included, type Item, type Query } from "@destack/sync";
import type { Moment } from "@destack/db";
import { ObjectQuery, Subscription } from "../client/query.ts";
import type { FindResult } from "../query/item.ts";
import { ObjectCollection, type ObjectClient, ObjectSource } from "../client/collection.ts";
import { ObjectError } from "../error/error.ts";
import type { RelationGraph } from "../query/query.ts";
import type { ObjectType } from "../object/object.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";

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
    /** The relations between the object types the queries reach. */
    readonly #relations: RelationGraph;
    /** Read a table's rows in the view. */
    readonly #read: TableReader;
    /** Refuse a call, as a method's reads change nothing. */
    readonly call: ObjectSource["call"];
    /** Refuse a reading call, as a method reads its home's rows directly. */
    readonly ask: ObjectSource["ask"];

    /** Follow queries of some related object types through a view's table reads. */
    constructor(relations: RelationGraph, read: TableReader) {
        // read through the view, refusing every method call
        const { call, ask } = ObjectSource.readOnly("a method's read");
        this.#relations = relations;
        this.#read = read;
        this.call = call;
        this.ask = ask;
    }

    /** Read each of some object types in a view, by key, as clients read them over a graph. */
    static collections<const Objects extends Readonly<Record<string, ObjectType>>>(
        objects: Objects,
        relations: RelationGraph,
        read: TableReader,
        moment: () => Moment,
    ): ObjectClient<Objects> {
        return ObjectCollection.each(new ViewSource(relations, read), objects, moment);
    }

    /** Follow a query's objects in the view, read once since the view stays the same. */
    rows(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Subscription<readonly FindResult[]> {
        // read the compiled query's items, selected and nested as the query asks
        const compiled: Query = {
            ...this.#relations.compile(object, query, "omitted"),
            scopes: "every",
        };
        const read = () => this.#items(compiled, undefined);
        const items: Subscription<readonly Item[]> = {
            ready: Promise.resolve(),
            read,
            watch: (signal) => ViewSource.#once(read, signal),
            close: async () => {},
        };

        return ObjectQuery.nest(items, compiled, query);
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

    /** Refuse an aggregate, which a call's reads measure nothing for. */
    measure(): never {
        return this.results();
    }

    /** Yield the view's one read, then wait out the follow, which sees no change. */
    static async *#once(
        read: () => Promise<readonly Item[]>,
        signal: AbortSignal,
    ): AsyncGenerator<readonly Item[]> {
        yield await read();
        await waitAborted(signal);
    }

    /** Read a level's items meeting a condition too, each with its included relations. */
    async #items(query: Query, condition: Condition | undefined): Promise<LevelItem[]> {
        // refuse what recorded reads cannot compute
        if (query.extras !== undefined && Object.keys(query.extras).length > 0) {
            throw ObjectError.of(
                "READ_INVALID",
                "method read is invalid: extras unsupported in method reads",
            );
        } else if (query.aggregate !== undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                "method read is invalid: aggregates unsupported in method reads",
            );
        }

        // read the level's records, a first unordered one by one point read where a key names it, as rows
        const where = ViewSource.#joined([query.where, condition]);
        const reader = this.#read(query.table);
        const rows =
            query.limit === 1 && query.orderBy === undefined
                ? ViewSource.#listed(await reader.findFirst(where === undefined ? {} : { where }))
                : await reader.findMany({
                      ...(where === undefined ? {} : { where }),
                      ...(query.orderBy === undefined ? {} : { orderBy: query.orderBy }),
                      ...(query.limit === undefined ? {} : { limit: query.limit }),
                  });
        const items = rows.map((record): LevelItem => ({
            row: query.table[TABLE].row(record),
            with: {},
            measures: {},
        }));

        // include each relation's items
        for (const name of Object.keys(query.with ?? {})) {
            await this.#include(query, name, items);
        }

        return items;
    }

    /** Set a relation's items on each item, one batched read per relation. */
    async #include(query: Query, name: string, items: LevelItem[]): Promise<void> {
        // meet the relation's condition and the include's
        const { relation, query: nested } = included(query, name);
        const where = ViewSource.#joined([relation.where, nested.where]);
        const target = where === undefined ? nested : { ...nested, where };
        const { on } = relation;
        const rows = items.map((item) => item.row);

        // join a related column to the item's column
        if (on.kind === "key") {
            const related = await this.#related(
                target,
                on.column,
                ViewSource.#values(rows, on.parent),
            );
            for (const item of items) {
                item.with[name] = related.get(ViewSource.#key(item.row[on.parent])) ?? [];
            }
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
            for (const item of items) {
                const key = ViewSource.#key(item.row[on.from.key]);
                item.with[name] = joins
                    .filter((join) => ViewSource.#key(join[on.from.column]) === key)
                    .flatMap((join) => related.get(ViewSource.#key(join[on.to.column])) ?? []);
            }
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

    /** List a row found, none for none. */
    static #listed(row: Row | undefined): Row[] {
        return row === undefined ? [] : [row];
    }

    /** Read the key of a column value, comparing values of any scalar type alike. */
    static #key(value: unknown): string {
        return JSON.stringify(value);
    }

    /** Meet the present conditions, none for none. */
    static #joined(conditions: readonly (Condition | undefined)[]): Condition | undefined {
        const present = conditions.filter((condition) => condition !== undefined);

        return present.length <= 1 ? present[0] : { AND: present };
    }
}
