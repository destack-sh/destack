import { type Row, TABLE, Table } from "@destack/db";
import { Condition, type ObjectType, type Status, controlled } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type JsonObject, type JsonValue, schema } from "@destack/schema";

/** The longest cell a summary table shows before cutting it, as a terminal line holds a few. */
const CELL_LENGTH = 48;

/** The columns a summary adds for a controlled type: how far each record is, and why. */
const CONTROLLED_COLUMNS = ["progress", "cause"] as const;

/** The status columns of a controlled record, which every controlled type's rows have. */
const CONTROLLED_STATUS = schema.looseObject({
    generation: schema.number(),
    conditions: schema.record(schema.string(), Condition),
});

/** The objects a store holds of one type, for a failed test's report. */
export class ObjectListing {
    /** The type. */
    readonly type: ObjectType;
    /** The objects' rows, as the store holds them. */
    readonly rows: readonly Row[];

    /** Take a type's rows. */
    constructor(type: ObjectType, rows: readonly Row[]) {
        this.type = type;
        this.rows = rows;
    }

    /** List the rows of each type a store keeps in tables. */
    static async list(store: ObjectStore): Promise<ObjectListing[]> {
        const listed = store.objects.filter(
            (type) => type.storage !== "external" && type.table[TABLE].storage === "table",
        );

        return await Promise.all(
            listed.map(async (type) => new ObjectListing(type, await store.rows(type))),
        );
    }

    /** The columns a summary shows: the title, the card, a controlled one's progress, the id. */
    get #columns(): readonly string[] {
        const { title } = this.type.presentation;
        const progress = this.type.has(controlled) ? CONTROLLED_COLUMNS : [];

        return [...new Set([...(title === undefined ? [] : [title]), ...this.type.card])].concat(
            progress,
            ["id"],
        );
    }

    /** Write the rows whole in JSON form, each column's value encoded. */
    json(): JsonObject[] {
        return this.rows.map((row) => Table.json(this.type.table, row));
    }

    /** Write the rows as an aligned summary table under the type's name and count. */
    text(): string {
        // write each row's cells under the column names
        const columns = this.#columns;
        const lines = [
            columns,
            ...this.rows.map((row) => columns.map((column) => this.#cell(row, column))),
        ];
        const widths = columns.map((_, index) =>
            Math.max(...lines.map((cells) => cells[index]?.length ?? 0)),
        );

        // pad each cell to its column's width
        const table = lines.map((cells) =>
            cells
                .map((cell, index) => cell.padEnd(widths[index] ?? 0))
                .join("  ")
                .trimEnd(),
        );

        return [
            `${this.type.name} (${this.rows.length})`,
            ...table.map((line) => `  ${line}`),
        ].join("\n");
    }

    /** Write a row's cell for a column, a controlled record's progress and cause derived. */
    #cell(row: Row, column: string): string {
        // derive how far a controlled record is, and the condition that keeps it from current
        const status = this.type.has(controlled) ? CONTROLLED_STATUS.parse(row) : undefined;
        let value: JsonValue | undefined;
        if (status !== undefined && column === "progress") {
            value = this.type.progress(status);
        } else if (status !== undefined && column === "cause") {
            const cause = this.type.cause(status);
            value =
                cause === null ? null : `${cause.name}: ${cause.condition?.reason ?? "missing"}`;
        } else {
            value = Table.json(this.type.table, row)[column];
        }

        // write a scalar as it is, a structure as compact JSON, cut to fit a line
        const text =
            value === null || value === undefined
                ? "-"
                : typeof value === "object"
                  ? JSON.stringify(value)
                  : String(value);

        return text.length > CELL_LENGTH ? `${text.slice(0, CELL_LENGTH - 1)}…` : text;
    }
}

/** Read the reason and message of a record's cause, null and empty for none. */
export function causeOf(
    type: ObjectType,
    row: Status,
): { readonly reason: string | null; readonly message: string } {
    const condition = type.cause(row)?.condition ?? null;

    return { reason: condition?.reason ?? null, message: condition?.message ?? "" };
}
