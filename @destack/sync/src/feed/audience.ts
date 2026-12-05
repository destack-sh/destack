import {
    sql,
    type SQL,
    type Table,
    Condition,
    type Match,
    Namespace,
    Predicate,
    type Row,
    Change,
    type LogPosition,
} from "@destack/db";
import type { Query } from "../query/query.ts";

/** An audience that shows and reads every row. */
export const EVERYONE: Audience = {
    watches: [],
    candidates: async () => ({ where: sql`true`, isExact: true }),
    readable: async () => sql`true`,
    key: "everyone",
    visible: async (_table, rows) => new Set(rows.keys()),
    concealable: () => [],
    conceals: async (_table, rows) => rows.map(() => []),
    redecides: async () => false,
    rows: async () => undefined,
    until: async () => undefined,
    refresh: async () => {},
};

/** Who a subscription serves: the rows it may have and the columns it may read. */
export interface Audience {
    /** The tables whose changes decide visibility. */
    readonly watches: readonly Watch[];
    /** Match the rows the subscriber may have, a superset that `visible` decides unless exact. */
    readonly candidates: (table: Table, permission?: string) => Promise<Candidates>;
    /** Match exactly the related rows the subscriber may have, where SQL reads them whole. */
    readonly readable: (table: Table) => Promise<SQL>;
    /** The name of what the audience decides by, alike for audiences deciding alike. */
    readonly key: string;
    /** Decide which rows the subscriber may have by index, under a query's permission too. */
    readonly visible: (
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
        permission?: string,
    ) => Promise<ReadonlySet<number>>;
    /** List the columns of a table the subscriber may not read on some rows. */
    readonly concealable: (table: Table) => readonly string[];
    /** List the columns the subscriber may not read on each row. */
    readonly conceals: (
        table: Table,
        rows: readonly Row[],
        position: LogPosition,
    ) => Promise<readonly (readonly string[])[]>;
    /** Read when the decisions next change by themselves. */
    readonly until: () => Promise<number | undefined>;
    /** Decide as of now once the `until` moment passed. */
    readonly refresh: () => Promise<void>;
    /** Report whether a change alters the audience's own decisions, deciding every row again. */
    readonly redecides: (change: Change) => Promise<boolean>;
    /** Find the other rows whose visibility a change may alter, read at some positions. */
    readonly rows: (
        change: Change,
    ) => Promise<
        ((positions: readonly LogPosition[]) => Promise<ReadonlyMap<Table, Condition>>) | undefined
    >;
}

/** The rows a subscriber may have, as a condition SQL reads. */
export interface Candidates {
    /** Match the rows, a superset of the visible ones unless exact. */
    readonly where: SQL;
    /** Whether the condition matches exactly the visible rows, which `visible` then keeps. */
    readonly isExact: boolean;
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
    /** List the routes some watches and other scopes wait on: each scope, any scope as one. */
    routes(watches: readonly Watch[], scopes: readonly string[]): string[] {
        return [
            ...new Set([
                ...watches.flatMap((watch) =>
                    watch.scopes === "every" ? [EVERY_SCOPE] : watch.scopes,
                ),
                ...scopes,
            ]),
        ];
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
