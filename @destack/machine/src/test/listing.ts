import { type Row, Table } from "@destack/db";
import type { ObjectType } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { type JsonObject, schema } from "@destack/schema";

/** The longest cell a summary table shows before cutting it, as a terminal line holds a few. */
const CELL_LENGTH = 48;

/** The columns a summary adds for a controlled type: how far each record is, and why. */
const CONTROLLED_COLUMNS = ["progress", "reason", "message"] as const;

/** The status columns of a controlled record, which every controlled type's rows have. */
const CONTROLLED_STATUS = schema.looseObject({
    generation: schema.number(),
    syncedGeneration: schema.number(),
    observedGeneration: schema.number(),
    reason: schema.string().nullable(),
    message: schema.string(),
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

    /** List the objects of each type a store holds as rows, leaving out types with files. */
    static async list(store: ObjectStore): Promise<ObjectListing[]> {
        const listed = store.objects.filter((type) => type.storage !== "external");

        return await Promise.all(
            listed.map(async (type) => new ObjectListing(type, await store.rows(type))),
        );
    }

    /** The columns a summary shows: the title, the card, a controlled one's progress, the id. */
    get #columns(): readonly string[] {
        const { title } = this.type.presentation;
        const progress = this.type.isControlled ? CONTROLLED_COLUMNS : [];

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

    /** Write a row's cell for a column, a controlled record's progress derived. */
    #cell(row: Row, column: string): string {
        // derive how far a controlled record is
        const status = this.type.isControlled ? CONTROLLED_STATUS.parse(row) : undefined;
        const value =
            column === "progress" && status !== undefined
                ? this.type.progress(status)
                : Table.json(this.type.table, row)[column];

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
