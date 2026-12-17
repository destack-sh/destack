import type * as db from "@destack/db";
import type { Extras, Relation } from "@destack/db";
import { included, type Item, type Query } from "@destack/sync";
import type * as sync from "@destack/sync";
import type { ObjectType, PermissionOf } from "../object/object.ts";
import type { ModelOf } from "./relation.ts";

/** A relational read of an object type's rows, with the trash a root selects. */
export type FindOptions<
    Object extends ObjectType,
    Objects extends ObjectType,
    Cardinality extends "one" | "many" = "many",
    Computed extends Extras = Extras,
> = db.FindOptions<ModelOf<Object, Objects>, Cardinality, Computed> & {
    /** Every scope the follower may read, instead of the followed scope's chain. */
    readonly scopes?: "every";
    /** Which trashed rows of a trashable type to select, none by default. */
    readonly deleted?: "exclude" | "include" | "only";
    /** Which archived rows of an archivable type to select, none by default. */
    readonly archived?: "exclude" | "include" | "only";
    /** Which template rows of a templated type to select, none by default. */
    readonly templates?: "exclude" | "include" | "only";
    /** The permission the caller also has on each row, beside reading it. */
    readonly permission?: PermissionOf<Object>;
};

/** Measures of an object type's rows per group, live like any read. */
export type AggregateOptions<
    Object extends ObjectType,
    Objects extends ObjectType,
> = sync.AggregateOptions<ModelOf<Object, Objects>>;

/** The condition of an object type's rows, over logged fields, a read's extras and relations. */
export type ConditionOf<
    Object extends ObjectType,
    Objects extends ObjectType,
    Computed extends Extras = {},
> = db.ConditionOf<ModelOf<Object, Objects>, Computed>;

/** The options a read takes as written: its condition checked as itself, the rest as inferred. */
export type FindInput<
    Object extends ObjectType,
    Objects extends ObjectType,
    Options,
    Computed extends Extras = {},
    Read = {},
> = {
    readonly [Key in keyof Options]: Key extends "where"
        ? ConditionOf<Object, Objects, Computed>
        : Key extends keyof FindOptions<Object, Objects, "many", Computed> | "extras" | keyof Read
          ? Options[Key]
          : never;
} & FindOptions<Object, Objects, "many", Computed> & { readonly extras?: Computed };

/** One relational read result of an object type: selected fields, extras and relation results. */
export type FindResult<
    Object extends ObjectType = ObjectType,
    Objects extends ObjectType = ObjectType,
    Options = {},
> = db.FindResult<ModelOf<Object, Objects>, Options>;

/** Nest an item's includes beside its row as its relations read, without aggregate includes. */
export function nestItem(item: Item, query: Query): FindResult {
    // return the row directly when no relations were included
    let hasIncludes = false;
    for (const name in item.with) {
        if (Object.hasOwn(item.with, name)) {
            hasIncludes = true;
            break;
        }
    }
    if (!hasIncludes) {
        return item.row;
    }

    // copy the row and attach each included relation
    return {
        ...item.row,
        ...Object.fromEntries(
            Object.entries(item.with).map(([name, items]) => {
                const include = included(query, name);

                return [
                    name,
                    relateItems(
                        include.relation,
                        items.map((entry) => nestItem(entry, include.query)),
                    ),
                ];
            }),
        ),
    };
}

/** Read a relation's items: a one relation's item or null, else every item. */
export function relateItems<Value>(
    relation: Relation,
    items: readonly Value[],
): Value | null | readonly Value[] {
    return relation.cardinality === "one" ? (items[0] ?? null) : items;
}
