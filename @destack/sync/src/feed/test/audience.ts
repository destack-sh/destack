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
    type LogPosition,
} from "@destack/db";
import type { Clock } from "@destack/environment";
import { type Audience, Invalidation, type Watch } from "../audience.ts";

/** Columns that only a permission reads, on the rows it is given for. */
export interface Guard {
    /** The permission. */
    readonly permission: string;
    /** The guarded columns. */
    readonly columns: readonly string[];
    /** The rows the permission is given for. */
    readonly where: Condition;
}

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

    /** The guard of each table. */
    readonly #guards: ReadonlyMap<Table, Guard>;

    /** Create the audience. */
    constructor(
        visible: ReadonlyMap<Table, Condition>,
        concealed: ReadonlyMap<
            Table,
            { readonly when: Condition; readonly columns: readonly string[] }
        > = new Map(),
        options: {
            readonly isInMemory?: boolean;
            readonly guards?: ReadonlyMap<Table, Guard>;
        } = {},
    ) {
        // store the conditions and their key
        this.#visible = visible;
        this.#concealed = concealed;
        this.#isInMemory = options.isInMemory ?? false;
        this.#guards = options.guards ?? new Map<Table, Guard>();
        this.key = JSON.stringify([
            this.#isInMemory,
            [...visible].map(([table, condition]) => [table[TABLE].sqlName, condition]),
            [...concealed].map(([table, hidden]) => [table[TABLE].sqlName, hidden]),
            [...this.#guards].map(([table, guard]) => [table[TABLE].sqlName, guard]),
        ]);
    }

    /** Match a table's visible rows: every row in memory, else exactly by the condition. */
    async candidates(
        table: Table,
        extent: "some" | "all",
        permission?: string,
    ): Promise<"all" | SQL> {
        // decide every row in memory
        if (this.#isInMemory) {
            return extent === "all" ? sql`false` : "all";
        }

        return extent === "all" ? "all" : await this.readable(table, permission);
    }

    /** Match exactly the visible rows of a table, those a permission is given for alone. */
    async readable(table: Table, permission?: string) {
        return Condition.render({ AND: this.#conditions(table, permission) }, table);
    }

    /** Decide which rows of a table are visible. */
    async visible(
        table: Table,
        rows: readonly Row[],
        _position?: LogPosition,
        permission?: string,
    ): Promise<ReadonlySet<number>> {
        return new Set(
            rows.flatMap((row, index) => (this.isVisible(table, row, permission) ? [index] : [])),
        );
    }

    /** List the columns hidden on some rows of a table. */
    concealable(table: Table): readonly string[] {
        return this.#concealed.get(table)?.columns ?? [];
    }

    /** List the permission guarding some columns of a table, if any. */
    guards(table: Table, columns: readonly string[]): readonly string[] {
        const guard = this.#guards.get(table);

        return guard?.columns.some((column) => columns.includes(column)) === true
            ? [guard.permission]
            : [];
    }

    /** List the columns hidden on each row. */
    async conceals(table: Table, rows: readonly Row[]): Promise<readonly (readonly string[])[]> {
        return rows.map((row) => this.hidden(table, row));
    }

    /** Decide the same at every time. */
    async until() {
        return undefined;
    }

    /** Decide the same after every position. */
    async next() {
        return undefined;
    }

    /** Continue deciding as before. */
    async refresh() {}

    /** Keep the access and the decisions on every change. */
    async invalidates(_changes: readonly Change[]): Promise<Invalidation> {
        return Invalidation.none;
    }

    /** Decide whether a row is visible, in memory. */
    isVisible(table: Table, row: Row, permission?: string): boolean {
        return this.#conditions(table, permission).every((condition) =>
            Predicate.matches(this.#compiled(condition, table), row),
        );
    }

    /** List the conditions on a table's visible rows, a permission's too. */
    #conditions(table: Table, permission: string | undefined): readonly Condition[] {
        const visible = this.#visible.get(table);
        const guard = permission === undefined ? undefined : this.#guards.get(table)?.where;

        return [visible, guard].filter((condition) => condition !== undefined);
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

/** An audience deciding by some conditions until a moment and by others once deciding after it. */
export class TimedAudience implements Audience {
    /** The name of the audience. */
    readonly key: string;
    /** The clock telling the time. */
    readonly #clock: Pick<Clock, "now">;
    /** The moment the other conditions decide from. */
    readonly #moment: number;
    /** The conditions deciding before the moment. */
    readonly #before: ConditionAudience;
    /** The conditions deciding from the moment on. */
    readonly #after: ConditionAudience;
    /** The conditions that decided last. */
    #current: ConditionAudience;
    /** Whether it decided any rows since, as an audience knows the end of its decisions alone. */
    #isDeciding = false;

    /** Decide by a clock with a moment the decisions change at. */
    constructor(
        clock: Pick<Clock, "now">,
        moment: number,
        before: ConditionAudience,
        after: ConditionAudience,
    ) {
        // store the clock, the moment and the conditions
        this.#clock = clock;
        this.#moment = moment;
        this.#before = before;
        this.#after = after;

        // decide as of now
        this.key = JSON.stringify([moment, before.key, after.key]);
        this.#current = this.#decided();
    }

    /** List the tables whose changes decide visibility: none. */
    watches(): readonly Watch[] {
        return [];
    }

    /** Match the candidates of a table's visible rows as decided last. */
    candidates(table: Table, extent: "some" | "all", permission?: string) {
        this.#isDeciding = true;

        return this.#current.candidates(table, extent, permission);
    }

    /** Match exactly the visible rows of a table as decided last. */
    readable(table: Table, permission?: string) {
        return this.#current.readable(table, permission);
    }

    /** Show the rows visible as decided last. */
    visible(table: Table, rows: readonly Row[], position?: LogPosition, permission?: string) {
        this.#isDeciding = true;

        return this.#current.visible(table, rows, position, permission);
    }

    /** List the columns hidden on some rows. */
    concealable(table: Table): readonly string[] {
        return this.#current.concealable(table);
    }

    /** List the permissions guarding some columns. */
    guards(table: Table, columns: readonly string[]): readonly string[] {
        return this.#current.guards(table, columns);
    }

    /** List the columns hidden on each row as decided last. */
    conceals(table: Table, rows: readonly Row[]): Promise<readonly (readonly string[])[]> {
        return this.#current.conceals(table, rows);
    }

    /** Read the moment the decisions change, absent before any and once decided after it. */
    async until(): Promise<number | undefined> {
        return this.#isDeciding && this.#current === this.#before ? this.#moment : undefined;
    }

    /** Read the moment the decisions change, whenever a subscriber left. */
    async next(): Promise<number | undefined> {
        return this.#moment;
    }

    /** Decide as of now. */
    async refresh(): Promise<void> {
        this.#current = this.#decided();
        this.#isDeciding = false;
    }

    /** Keep the access and the decisions on every change. */
    async invalidates(_changes: readonly Change[]): Promise<Invalidation> {
        return Invalidation.none;
    }

    /** Read the conditions deciding as of now. */
    #decided(): ConditionAudience {
        return this.#clock.now() < this.#moment ? this.#before : this.#after;
    }
}

/** Decide a condition on an application row of a table. */
export function matches(condition: Condition, table: Table, row: Row): boolean {
    const predicate = Condition.resolve(condition, Namespace.fields(table));

    return Predicate.matches(Predicate.compile(predicate, table), row);
}
