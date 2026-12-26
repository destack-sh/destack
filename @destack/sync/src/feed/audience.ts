import {
    sql,
    type SQL,
    TABLE,
    type Table,
    Condition,
    type Match,
    Namespace,
    Predicate,
    type Row,
    Change,
    type LogPosition,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import type { ColumnGuards } from "../query/node.ts";
import type { Query } from "../query/query.ts";

/** An audience that shows and reads every row. */
export const EVERYONE: Audience = {
    watches: () => [],
    candidates: async () => "all",
    readable: async () => sql`true`,
    key: "everyone",
    visible: async (_table, rows) => new Set(rows.keys()),
    concealable: () => [],
    guards: () => [],
    conceals: async (_table, rows) => rows.map(() => []),
    invalidates: async () => Invalidation.none,
    until: async () => undefined,
    next: async () => undefined,
    refresh: async () => {},
};

/** What some changes invalidate: the access, every row, or some rows. */
export interface Invalidation {
    /** The changes to the audience's access, which it refreshes. */
    readonly access: readonly Change[];
    /** The changes that decide every row again. */
    readonly all: readonly Change[];
    /** Read the other rows whose visibility the changes may alter, absent when they alter none. */
    readonly rows:
        | ((snapshots: readonly Snapshot[]) => Promise<ReadonlyMap<Table, Condition>>)
        | undefined;
}

/** What some changes invalidate. */
export const Invalidation = {
    /** Invalidate nothing. */
    none: { access: [], all: [], rows: undefined } satisfies Invalidation,

    /** Decide whether some changes invalidate anything. */
    isAny(invalidation: Invalidation): boolean {
        const { access, all, rows } = invalidation;

        return access.length > 0 || all.length > 0 || rows !== undefined;
    },
};

/** Who a subscription serves: the rows it may have and the columns it may read. */
export interface Audience {
    /** List the tables whose changes decide visibility, narrowed to queried tables when given. */
    readonly watches: (tables?: ReadonlySet<Table>) => readonly Watch[];
    /**
     * Match the rows that `visible` may keep, or those of them that it keeps for sure.
     *
     * Return "all" where every row may be kept, or where every candidate is for sure.
     */
    readonly candidates: (
        table: Table,
        extent: "some" | "all",
        permission?: string,
        scopes?: Query["scopes"],
    ) => Promise<"all" | SQL>;
    /**
     * Match exactly the related rows the subscriber may have, where SQL reads them whole.
     *
     * The condition holds within the given scopes alone, which the caller matches too.
     */
    readonly readable: (
        table: Table,
        permission?: string,
        scopes?: Query["scopes"],
        where?: Condition,
    ) => Promise<SQL>;
    /** The name of what the audience decides by, alike for audiences deciding alike. */
    readonly key: string;
    /** Digest the access that decides now, which a replica records with its rows. */
    readonly digest?: () => Promise<string>;
    /** Decide which rows the subscriber may have by index, under a query's permission too. */
    readonly visible: (
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
        permission?: string,
    ) => Promise<ReadonlySet<number>>;
    /** List the columns the subscriber may not read on some rows, but a permission's. */
    readonly concealable: (table: Table, permission?: string) => readonly string[];
    /** List the permissions guarding some columns. */
    readonly guards: ColumnGuards;
    /** List the columns the subscriber may not read on each row. */
    readonly conceals: (
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
    ) => Promise<readonly (readonly string[])[]>;
    /** Read when the decisions next change by themselves. */
    readonly until: () => Promise<number | undefined>;
    /** Read when the decisions first change by themselves after a position, absent for never. */
    readonly next: (after: LogPosition) => Promise<number | undefined>;
    /** Decide by the access at a position, as of now. */
    readonly refresh: (position: LogPosition) => Promise<void>;
    /** Copy the audience for an evaluation, which refreshes it alone, absent without state. */
    readonly fork?: () => Audience;
    /** Read what some changes invalidate: the access, every row, or some rows. */
    readonly invalidates: (changes: readonly Change[]) => Promise<Invalidation>;
    /** Read the follower's mutation id from a commit's caller and request, absent for others. */
    readonly mutation?: (caller: string, request: string) => string | undefined;
    /** Build the log begin key for one of the follower's pending mutation ids. */
    readonly request?: (
        id: string,
    ) => { readonly caller: string; readonly request: string } | undefined;
}

/** The tables and scopes whose changes decide what a subscriber has. */
export interface Watch {
    /** The logged table. */
    readonly table: Table;
    /** The scopes whose changes matter, or every scope. */
    readonly scopes: Query["scopes"];
    /** The compiled condition of the rows whose changes matter, absent for every row. */
    readonly match?: Match;
}

/** The route of changes in any scope, beside the route of each scope. */
export const EVERY_SCOPE = "*";

/** Watches of logged tables. */
export const Watch = {
    /** Format one table-and-scope wake route. */
    route(table: Table, scope: string): string {
        return `${table[TABLE].sqlName}\0${scope}`;
    },

    /** List the routes some watches and other scopes wait on. */
    routes(watches: readonly Watch[], scopes: readonly string[]): string[] {
        // collect each unique table-scope route and scope directly into one set
        const routes = new Set<string>(scopes);
        for (const watch of watches) {
            // add the wildcard route when watching every scope
            if (watch.scopes === "every") {
                routes.add(Watch.route(watch.table, EVERY_SCOPE));
            }
            // add one route per watched scope
            else {
                for (const scope of watch.scopes) {
                    routes.add(Watch.route(watch.table, scope));
                }
            }
        }

        return [...routes];
    },

    /** Watch a table's changes in some scopes, of the rows a condition matches, compiled once. */
    of(table: Table, scopes: Query["scopes"], where?: Condition): Watch {
        // watch every row without a condition
        if (where === undefined) {
            return { table, scopes };
        }

        // compile the condition once for every change the watch sees
        const predicate = Condition.resolve(where, Namespace.fields(table));

        return { table, scopes, match: Predicate.compile(predicate, table) };
    },

    /** Decide whether a change is of a watched table, scope and row. */
    matches(watches: readonly Watch[], change: Change): boolean {
        return watches.some((entry) => {
            // require the table and scope
            if (
                entry.table !== change.table ||
                (entry.scopes !== "every" && !entry.scopes.includes(change.scope))
            ) {
                return false;
            }

            // require the row to match before or after the change
            const { match } = entry;

            return (
                match === undefined ||
                [Change.before(change), Change.after(change)].some(
                    (image) => image !== null && Predicate.matches(match, image),
                )
            );
        });
    },

    /** Join the scopes some watches read for one log read, absent when one reads every scope. */
    scopes(watches: readonly Watch[]): string[] | undefined {
        const scopes = new Set<string>();
        for (const { scopes: watched } of watches) {
            if (watched === "every") {
                return undefined;
            }
            for (const scope of watched) {
                scopes.add(scope);
            }
        }

        return [...scopes];
    },
};
