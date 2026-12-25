import {
    ColumnValue,
    type FindOptions,
    type Relation,
    Relations,
    type Row,
    type Table,
} from "@destack/db";
import { schema } from "@destack/schema";
import { type Aggregate, AggregateGroup } from "./aggregate.ts";

/** What a subscriber's query selects at one level: a relational read, or aggregates of its rows. */
export interface QuerySelection extends FindOptions {
    /** The related rows each selected row includes, by relation: every row, or a selection. */
    readonly with?: { readonly [Name in string]?: true | QuerySelection };
    /** The aggregates stored instead of rows. */
    readonly aggregate?: Aggregate;
}

/** Rows of one logged table a subscriber stores, with their included rows, or aggregates. */
export interface Query extends QuerySelection {
    /** The logged table. */
    readonly table: Table;
    /** The scopes whose rows the query selects, or every scope. */
    readonly scopes: readonly string[] | "every";
    /** The relations that `with`, `exists`, lookups and rollups follow. */
    readonly relations?: Relations;
    /** The enums whose every value has the limit for its rows, one limit for all without them. */
    readonly limitBy?: readonly string[];
    /** The permission the subscriber also has on each row, which the audience reads. */
    readonly permission?: string;
}

/** One result of a query: its row, and what each include selects for it by the include's name. */
export type Item = {
    /** The row's readable columns and computed values. */
    readonly row: Row;
    /** Each include's items, a key include's item as a one-element or empty list. */
    readonly with: Readonly<Record<string, readonly Item[]>>;
    /** Each aggregate include's groups, a whole include's measures as one ungrouped group. */
    readonly measures: Readonly<Record<string, readonly AggregateGroup[]>>;
};

/** One result of a query, as it crosses a channel. */
export const Item: schema.Schema<Item> = schema.lazy(() =>
    schema.object({
        /** The row's readable columns and computed values. */
        row: schema.record(schema.string(), ColumnValue),
        /** Each include's items. */
        with: schema.record(schema.string(), schema.array(Item)),
        /** Each aggregate include's groups. */
        measures: schema.record(schema.string(), schema.array(AggregateGroup)),
    }),
);

/** Resolve a query's included relation as a query of the related table, with the relation. */
export function included(
    query: Query,
    name: string,
): { readonly relation: Relation; readonly query: Query } {
    // find the relation by the root's schema, which nested queries inherit
    const relations = query.relations ?? new Relations();
    const relation = relations.get(query.table, name);
    const selected = query.with?.[name];

    return {
        relation,
        query: {
            ...(selected === undefined || selected === true ? {} : selected),
            table: relation.table,
            scopes: query.scopes,
            relations,
        },
    };
}
