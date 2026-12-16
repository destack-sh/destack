import {
    sql,
    TABLE,
    type Table,
    Condition,
    Namespace,
    Predicate,
    type Match,
    type Row,
    type Change,
    type LogReplay,
} from "@destack/db";
import { type Audience, Invalidation, type Watch } from "../audience.ts";

/** An audience deciding by conditions per table, in SQL and in memory or only in memory. */
export class ConditionAudience implements Audience {
    /** The tables whose changes decide visibility: none. */
    readonly watches: readonly Watch[] = [];
    /** The name of the conditions. */
    readonly key: string;
    /** The condition of each table's visible rows. */
    readonly #visible: ReadonlyMap<Table, Condition>;
    /** The compiled conditions. */
    readonly #matches = new Map<Condition, Match>();
    /** Whether rows are decided only in memory. */
    readonly #isInMemory: boolean;
    /** The caller key the follower's own requests are recorded under, absent for none. */
    readonly #caller: string | undefined;
    /** The columns hidden on a table's rows meeting a condition. */
    readonly #concealed: ReadonlyMap<
        Table,
        { readonly when: Condition; readonly columns: readonly string[] }
    >;

    /** Create the audience. */
    constructor(
        visible: ReadonlyMap<Table, Condition>,
        concealed: ReadonlyMap<
            Table,
            { readonly when: Condition; readonly columns: readonly string[] }
        > = new Map(),
        options: { readonly isInMemory?: boolean; readonly caller?: string } = {},
    ) {
        // store the conditions and their key
        this.#visible = visible;
        this.#concealed = concealed;
        this.#isInMemory = options.isInMemory ?? false;
        this.#caller = options.caller;
        this.key = JSON.stringify([
            this.#isInMemory,
            [...visible].map(([table, condition]) => [table[TABLE].sqlName, condition]),
            [...concealed].map(([table, hidden]) => [table[TABLE].sqlName, hidden]),
        ]);
    }

    /** Match a table's visible rows: every row in memory, else exactly by the condition. */
    async candidates(table: Table) {
        return this.#isInMemory ? sql`true` : await this.readable(table);
    }

    /** Report whether the candidates are exact: by the condition, unless in memory. */
    isExact(): boolean {
        return !this.#isInMemory;
    }

    /** Match exactly the visible rows of a table by its condition, every row without one. */
    async readable(table: Table) {
        const condition = this.#visible.get(table);

        return condition === undefined ? sql`true` : Condition.render(condition, table);
    }

    /** Decide which rows of a table are visible. */
    async visible(table: Table, rows: readonly Row[]): Promise<ReadonlySet<number>> {
        return new Set(rows.flatMap((row, index) => (this.isVisible(table, row) ? [index] : [])));
    }

    /** Read the follower's own request key, the request as recorded. */
    mutation(request: Pick<LogReplay, "caller" | "request">): string | undefined {
        return request.caller === this.#caller ? request.request : undefined;
    }

    /** List the columns hidden on some rows of a table. */
    concealable(table: Table): readonly string[] {
        return this.#concealed.get(table)?.columns ?? [];
    }

    /** List the columns hidden on each row. */
    async conceals(table: Table, rows: readonly Row[]): Promise<readonly (readonly string[])[]> {
        return rows.map((row) => this.hidden(table, row));
    }

    /** Decide the same at every time. */
    async until() {
        return undefined;
    }

    /** Continue deciding as before. */
    async refresh() {}

    /** Keep the access and the decisions on every change. */
    async invalidates(_changes: readonly Change[]): Promise<Invalidation> {
        return Invalidation.none;
    }

    /** Decide whether a row is visible, in memory. */
    isVisible(table: Table, row: Row): boolean {
        const condition = this.#visible.get(table);

        return condition === undefined || Predicate.matches(this.#compiled(condition, table), row);
    }

    /** List the columns hidden on a row, in memory. */
    hidden(table: Table, row: Row): readonly string[] {
        const concealed = this.#concealed.get(table);

        return concealed !== undefined &&
            Predicate.matches(this.#compiled(concealed.when, table), row)
            ? concealed.columns
            : [];
    }

    /** Compile a condition of a table once. */
    #compiled(condition: Condition, table: Table): Match {
        let match = this.#matches.get(condition);
        if (match === undefined) {
            match = Predicate.compile(Condition.resolve(condition, Namespace.fields(table)), table);
            this.#matches.set(condition, match);
        }

        return match;
    }
}

/** Decide a condition on an application row of a table. */
export function matches(condition: Condition, table: Table, row: Row): boolean {
    const predicate = Condition.resolve(condition, Namespace.fields(table));

    return Predicate.matches(Predicate.compile(predicate, table), row);
}
