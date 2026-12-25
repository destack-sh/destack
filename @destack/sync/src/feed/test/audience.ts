import {
    sql,
    type SQL,
    TABLE,
    type Table,
    Condition,
    Namespace,
    Predicate,
    type Match,
    type Row,
    type Change,
} from "@destack/db";
import { type Audience, Invalidation, type Watch } from "../audience.ts";

/** An audience deciding by conditions per table, in SQL and in memory or only in memory. */
export class ConditionAudience implements Audience {
    /** List the tables whose changes decide visibility: none. */
    watches(): readonly Watch[] {
        return [];
    }
    /** The name of the conditions. */
    readonly key: string;
    /** The condition of each table's visible rows. */
    readonly #visible: ReadonlyMap<Table, Condition>;
    /** The compiled conditions. */
    readonly #matches = new Map<Condition, Match>();
    /** Whether rows are decided only in memory. */
    readonly #isInMemory: boolean;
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
        options: { readonly isInMemory?: boolean } = {},
    ) {
        // store the conditions and their key
        this.#visible = visible;
        this.#concealed = concealed;
        this.#isInMemory = options.isInMemory ?? false;
        this.key = JSON.stringify([
            this.#isInMemory,
            [...visible].map(([table, condition]) => [table[TABLE].sqlName, condition]),
            [...concealed].map(([table, hidden]) => [table[TABLE].sqlName, hidden]),
        ]);
    }

    /** Match a table's visible rows: every row in memory, else exactly by the condition. */
    async candidates(table: Table, extent: "some" | "all"): Promise<"all" | SQL> {
        // decide every row in memory
        if (this.#isInMemory) {
            return extent === "all" ? sql`false` : "all";
        }

        return extent === "all" ? "all" : await this.readable(table);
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

    /** List the columns hidden on some rows of a table. */
    concealable(table: Table): readonly string[] {
        return this.#concealed.get(table)?.columns ?? [];
    }

    /** List no guards, as conditions hide columns. */
    guards(): readonly string[] {
        return [];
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
