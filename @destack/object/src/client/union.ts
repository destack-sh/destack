import type { OrderBy, Row } from "@destack/db";
import type { ObjectQuery } from "./query.ts";
import type { ObjectType } from "../object/object.ts";

/** How a union orders and limits its members' rows. */
export interface UnionOptions<Read = Row> {
    /** How the merged rows sort, by fields every member's rows share. */
    readonly orderBy: OrderBy<Read>;
    /** The most rows the union has. */
    readonly limit: number;
    /** Where the rows of each type come from, their home by default. */
    readonly source?: (type: ObjectType) => QuerySource;
}

/** Where a live query's rows come from: their home, which it follows, or the device alone. */
export type QuerySource = "home" | "device";

/** The items of a union's members, whose shared fields the union orders by. */
export type MemberItem<Members extends Readonly<Record<string, ObjectQuery<readonly object[]>>>> =
    Members[keyof Members] extends ObjectQuery<readonly (infer Selected)[]> ? Selected : never;

/** One entry of a union: a member's name and a row its query selects. */
export type UnionEntry<Members extends Readonly<Record<string, ObjectQuery<readonly object[]>>>> = {
    readonly [Name in keyof Members & string]: {
        readonly name: Name;
        readonly row: Members[Name] extends ObjectQuery<readonly (infer Selected)[]>
            ? Selected
            : never;
    };
}[keyof Members & string];
