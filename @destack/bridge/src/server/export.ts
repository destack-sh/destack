import { type Table, TABLE } from "@destack/db";
import type { JsonObject } from "@destack/schema";
import { record } from "../object/record.ts";
import { source } from "../object/source.ts";

/** The state of a source that only its space has: the watch, the listing, and the wakes. */
const SPACE_STATE = {
    watch: null,
    listing: null,
    count: null,
    wokenAt: null,
    refilledAt: null,
    prunedAt: null,
} as const;

/** The sources and records that a space's file has. */
export class SourceExport {
    /** The table of the sources. */
    static readonly table: Table = source.table;

    /** The identifiers of the sources that the file has. */
    readonly #sources: ReadonlySet<unknown>;
    /** The current time. */
    readonly #now: number;

    /** Select the sources with an account. */
    constructor(sources: readonly JsonObject[], now: number) {
        // store the sources and the time
        this.#sources = new Set(
            sources.filter((row) => SourceExport.isIncluded(row)).map(({ id }) => id),
        );
        this.#now = now;
    }

    /** Report whether a table has sources or records. */
    static has(table: Table): boolean {
        return isTable(table, source.table) || isTable(table, record.table);
    }

    /** Report whether a file has a source: one with an account. */
    static isIncluded(row: JsonObject): boolean {
        return (row["loanId"] ?? null) !== null;
    }

    /** Write the row of a source or record for a file, absent for one that the file lacks. */
    row(table: Table, row: JsonObject): JsonObject | undefined {
        // start the source again in the other space
        if (isTable(table, source.table)) {
            const isActive =
                (row["endedAt"] ?? null) === null && (row["suspendedAt"] ?? null) === null;
            const dueAt = isActive ? this.#now : null;

            return this.#sources.has(row["id"]) ? { ...row, ...SPACE_STATE, dueAt } : undefined;
        }
        // leave out the record of a missing source
        else if (!this.#sources.has(row["sourceId"])) {
            return undefined;
        }

        // refuse an unsent change, which the first space sends
        const isUnsent = ["plannedAt", "changedAt", "progress"].some(
            (name) => (row[name] ?? null) !== null,
        );

        return isUnsent
            ? {
                  ...row,
                  plannedAt: null,
                  changedAt: null,
                  progress: null,
                  refusedAt: this.#now,
                  refusedReason: "disconnected",
                  refusedValues: null,
              }
            : row;
    }
}

/** Report whether two tables have one SQL name. */
function isTable(one: Table, other: Table): boolean {
    return one[TABLE].sqlName === other[TABLE].sqlName;
}
