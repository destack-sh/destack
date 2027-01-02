import {
    Condition,
    Expression,
    ModelQueryBuilder,
    Moment,
    Namespace,
    Now,
    Predicate,
    type Operator,
    type Relations,
    TABLE,
    type Table,
} from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { type Clock, waitUntil } from "@destack/environment";
import { Node } from "./node.ts";
import type { Query, QuerySelection } from "./query.ts";

/** The comparisons that change once the time reaches a field's value, and those once it passes. */
const REACHED: Readonly<Partial<Record<Operator, boolean>>> = {
    lte: true,
    gt: true,
    lt: false,
    gte: false,
};

/** One comparison of a table's column or extra against an exact time. */
interface Comparison {
    /** The table owning the compared field. */
    readonly table: Table;
    /** The scopes the query reads on the table. */
    readonly scopes: Query["scopes"];
    /** The relation graph for any extra on this selection. */
    readonly relations: Relations | undefined;
    /** The selection's computed extras, absent when none are declared. */
    readonly extras: QuerySelection["extras"];
    /** The compared column or extra name. */
    readonly column: string;
    /** Non-time conditions on the same table beside the compared field. */
    readonly beside: Condition | undefined;
    /** The exact time placeholder. */
    readonly time: Now;
    /** Whether the comparison changes as the time reaches the value, not once it passes. */
    readonly isReached: boolean;
}

/** A query with exact times. */
export class QueryTime {
    /** The unbound query as requested. */
    readonly query: Query;
    /** The query with its exact times bound at its creation instant. */
    readonly bound: Query;
    /** The exact time comparisons across the query and its includes. */
    readonly #comparisons: readonly Comparison[];
    /** The UTC millisecond instant this query was bound at. */
    readonly #at: number;
    /** The tables whose writes can move the next due instant. */
    readonly tables: ReadonlySet<Table>;
    /** The next due instant: undefined while unread, null when none is due, else UTC ms. */
    #due: number | null | undefined;

    /** Track a query with its exact time comparisons bound at a UTC instant. */
    private constructor(query: Query, comparisons: readonly Comparison[], at: number) {
        // store the query, bound form and compared tables
        this.query = query;
        this.bound = QueryTime.#bindSelection(query, { now: at, timeZone: "UTC" });
        this.#comparisons = comparisons;
        this.#at = at;
        const tables = new Set<Table>();
        for (const { table, extras, column, relations } of comparisons) {
            tables.add(table);
            const extra = extras?.[column];
            if (extra !== undefined && relations !== undefined) {
                for (const { via } of [
                    ...Expression.lookups(extra),
                    ...Expression.rollups(extra),
                ]) {
                    const relation = relations.get(table, via);
                    if (relation !== undefined) {
                        tables.add(relation.table);
                        if (relation.on.kind === "junction") {
                            tables.add(relation.on.table);
                        }
                    }
                }
            }
        }
        this.tables = tables;
        this.#due = undefined;
    }

    /** Extract a query's exact time comparisons bound at a UTC instant, absent when it has none. */
    static of(query: Query, at: number): QueryTime | undefined {
        // collect exact time comparisons
        const comparisons: Comparison[] = [];
        QueryTime.#collect(query.table, query, query.scopes, query.relations, comparisons);

        return comparisons.length === 0 ? undefined : new QueryTime(query, comparisons, at);
    }

    /** Bind the times of a query's condition at a moment, all by default or calendar ones alone. */
    static bind<Selection extends { readonly where?: Condition | undefined }>(
        query: Selection,
        moment: Moment,
        times: "all" | "calendar" = "all",
    ): Selection {
        // skip queries without a condition
        const { where } = query;
        if (where === undefined) {
            return query;
        }
        const read = (name: string) => {
            if (times === "all") {
                return Moment.read(moment, name);
            }
            const time = Now.parse(name);

            return time !== undefined && time.next(moment) !== undefined
                ? time.at(moment)
                : { placeholder: name };
        };

        return { ...query, where: Condition.bind(where, read) };
    }

    /** List the time of each comparison of a condition, one twice where two compare with it. */
    static read(where: Condition): readonly Now[] {
        const times: Now[] = [];
        Condition.bind(where, (name) => {
            const time = Now.parse(name);
            if (time !== undefined) {
                times.push(time);
            }

            return { placeholder: name };
        });

        return times;
    }

    /** Compute the earliest deadline across an optional floor and a set of queries. */
    static async earliest(
        database: DatabaseConnection,
        queries: Iterable<QueryTime>,
        floor?: number,
    ): Promise<number | undefined> {
        // find the earliest due instant
        let earliest = floor;
        for (const each of queries) {
            const next = await each.due(database);
            if (next !== undefined && (earliest === undefined || next < earliest)) {
                earliest = next;
            }
        }

        return earliest;
    }

    /** Clear the cached due instant when a compared table changed. */
    invalidate(changedTables: ReadonlySet<Table>): void {
        if (!this.tables.isDisjointFrom(changedTables)) {
            this.#due = undefined;
        }
    }

    /** Read the earliest UTC instant a row crosses any comparison from the bound instant. */
    async due(database: DatabaseConnection): Promise<number | undefined> {
        // return the cached due instant
        if (this.#due !== undefined) {
            return this.#due ?? undefined;
        }

        // read each comparison's next value
        let earliest: number | undefined;
        const moment = { now: this.#at, timeZone: "UTC" };
        for (const {
            table,
            scopes,
            relations,
            extras,
            column: name,
            beside,
            time,
            isReached,
        } of this.#comparisons) {
            const bound = time.at(moment);
            const future: Condition = {
                AND: [
                    Node.scoped(scopes),
                    ...(beside === undefined ? [] : [beside]),
                    { [name]: isReached ? { gt: bound } : { gte: bound } },
                ],
            };
            const reader = new ModelQueryBuilder(database, table, relations ?? database.relations);
            const row = await reader.findFirst({
                ...(extras === undefined ? {} : { extras }),
                where: future,
                orderBy: { [name]: "asc" },
            });
            const next = time.due(row?.[name], isReached);
            if (next !== undefined && (earliest === undefined || next < earliest)) {
                earliest = next;
            }
        }
        this.#due = earliest ?? null;

        return earliest;
    }

    /** Report whether an operator is an ordered time comparison. */
    static isOrdered(operator: Operator): boolean {
        return REACHED[operator] !== undefined;
    }

    /** Keep non-time conditions on the table's own columns beside a compared field. */
    static #beside(table: Table, where: Condition, name: string): Condition | undefined {
        // keep non-time conditions on this table
        const definition = table[TABLE];
        const conditions: Condition[] = [];
        for (const conjunct of Condition.conjuncts(where)) {
            for (const [key, value] of Object.entries(conjunct)) {
                if (
                    key !== name &&
                    (Object.hasOwn(definition.columns, key) ||
                        Object.hasOwn(definition.composites, key)) &&
                    QueryTime.read({ [key]: value }).length === 0
                ) {
                    conditions.push({ [key]: value });
                }
            }
        }

        return conditions.length === 0
            ? undefined
            : conditions.length === 1
              ? conditions[0]
              : { AND: conditions };
    }

    /** Report whether a parsed Now placeholder is an exact time. */
    static #isInstant(time: Now): boolean {
        return time.unit === undefined && time.scale !== "date";
    }

    /** Collect exact time comparisons from a selection and its included relations. */
    static #collect(
        table: Table,
        selection: QuerySelection,
        scopes: Query["scopes"],
        relations: Relations | undefined,
        into: Comparison[],
    ): void {
        // read comparisons on this table's fields
        if (selection.where !== undefined) {
            const fields = Namespace.fields(table, { extras: selection.extras ?? {} });
            const resolved = Condition.resolve(table[TABLE].condition(selection.where), fields);
            for (const { name, operator, time } of Predicate.times(resolved)) {
                const isReached = REACHED[operator];
                if (isReached !== undefined && QueryTime.#isInstant(time)) {
                    const beside = QueryTime.#beside(table, selection.where, name);
                    into.push({
                        table,
                        scopes,
                        relations,
                        extras: selection.extras,
                        column: name,
                        beside,
                        time,
                        isReached,
                    });
                }
            }
        }

        // collect comparisons in included relations
        if (selection.with === undefined || relations === undefined) {
            return;
        }
        for (const [name, child] of Object.entries(selection.with)) {
            if (child === undefined || child === true) {
                continue;
            }
            const relation = relations.get(table, name);
            if (relation !== undefined) {
                QueryTime.#collect(relation.table, child, scopes, relations, into);
            }
        }
    }

    /** Bind exact times across a selection and its included relations. */
    static #bindSelection<Selection extends QuerySelection>(
        selection: Selection,
        moment: { readonly now: number; readonly timeZone: string },
    ): Selection {
        // bind this selection's condition
        const where =
            selection.where === undefined
                ? undefined
                : Condition.bind(selection.where, (name) => {
                      const time = Now.parse(name);

                      return time !== undefined && QueryTime.#isInstant(time)
                          ? time.at(moment)
                          : { placeholder: name };
                  });

        // bind included relations
        const children =
            selection.with === undefined
                ? undefined
                : Object.fromEntries(
                      Object.entries(selection.with).map(([name, child]) => [
                          name,
                          child === undefined || child === true
                              ? child
                              : QueryTime.#bindSelection(child, moment),
                      ]),
                  );

        return {
            ...selection,
            ...(where === undefined ? {} : { where }),
            ...(children === undefined ? {} : { with: children }),
        };
    }
}

/** One clock timer that aborts its signal at a deadline, until cancelled or stopped. */
export class Deadline {
    /** The UTC millisecond instant the timer fires at. */
    readonly until: number;
    /** Aborts once the deadline arrives or the deadline is cancelled. */
    readonly #fired: AbortController;
    /** Aborts the underlying sleep when stopped or cancelled. */
    readonly #stopped: AbortController;

    /** Arm a timer for a deadline on a clock. */
    constructor(clock: Pick<Clock, "now" | "sleep">, until: number) {
        // sleep until the deadline
        this.until = until;
        this.#fired = new AbortController();
        this.#stopped = new AbortController();
        void waitUntil(clock, until, this.#stopped.signal).then(
            () => this.#fired.abort(),
            () => undefined,
        );
    }

    /** The signal that aborts once the deadline arrives. */
    get signal(): AbortSignal {
        return this.#fired.signal;
    }

    /** Stop the timer and wake any waiter waiting on this deadline. */
    cancel(): void {
        this.#fired.abort();
        this.#stopped.abort();
    }

    /** Stop the timer without aborting its signal. */
    stop(): void {
        this.#stopped.abort();
    }
}
