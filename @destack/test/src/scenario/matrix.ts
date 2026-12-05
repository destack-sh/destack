import type { Scenario } from "@destack/scenario";
import { type JsonObject, JsonValue, present } from "@destack/schema";
import { join } from "node:path";
import { MATRIX_VARIABLE } from "../config/variable.ts";
import { testHost } from "../host/index.ts";

/** The room around each cell of a sheet, and the height of its label, in pixels. */
const SHEET_GAP = 16;

/** The height of a cell's label on a sheet, in pixels. */
const SHEET_LABEL = 24;

/** The byte offset of a PNG's width in its IHDR chunk, its height following. */
const PNG_WIDTH_OFFSET = 16;

/** One axis a run plays each scenario across: a global's dotted path and the values it takes. */
export interface MatrixAxis {
    /** The global's dotted path, such as `theme.name`. */
    readonly path: string;
    /** Its values, in order. */
    readonly values: readonly JsonValue[];
}

/** One cell of a matrix: its name and the globals it sets. */
export interface MatrixCell {
    /** Its values joined by dashes, such as `enceladus-dark`, which names its directory too. */
    readonly name: string;
    /** The value of each axis, by its path. */
    readonly values: Readonly<Record<string, JsonValue>>;
}

/** The axes a run plays each scenario across, every combination of their values a cell. */
export class Matrix {
    /** The axes, the last one the sheet's columns. */
    readonly axes: readonly MatrixAxis[];

    /** Open a matrix over its axes. */
    constructor(axes: readonly MatrixAxis[]) {
        this.axes = axes;
    }

    /** Read the matrix the run asks for, none for a run that plays each scenario once. */
    static listed(): Matrix {
        // read each axis as `path=value,value`, a value as JSON where it parses, else as text
        const listed = testHost().process.variables[MATRIX_VARIABLE] ?? "";
        const axes = listed
            .split(";")
            .filter((axis) => axis !== "")
            .map((axis) => {
                const [path = "", values = ""] = axis.split("=");
                if (path === "" || values === "") {
                    throw new TypeError(`matrix axis '${axis}' is invalid: write path=value,value`);
                }

                return { path, values: values.split(",").map(valueOf) };
            });

        return new Matrix(axes);
    }

    /** Cross the axes into their cells, the first axis changing slowest. */
    cells(): MatrixCell[] {
        let cells: MatrixCell[] = [{ name: "", values: {} }];
        for (const axis of this.axes) {
            // extend every cell with every value of the axis
            // NOTE #Robustness: a time value such as `start` puts a colon in the name, which Windows refuses in paths
            cells = cells.flatMap((cell) =>
                axis.values.map((value) => ({
                    name: cell.name === "" ? textOf(value) : `${cell.name}-${textOf(value)}`,
                    values: { ...cell.values, [axis.path]: value },
                })),
            );
        }

        return this.axes.length === 0 ? [] : cells;
    }

    /** Play a scenario in each cell: its globals with the cell's values set, none without axes. */
    scenarios(scenario: Scenario): { readonly cell: MatrixCell; readonly scenario: Scenario }[] {
        // set each cell's values over the scenario's globals, as its interaction accepts them
        const interaction = present(scenario.interaction, `the interaction of '${scenario.name}'`);

        return this.cells().map((cell) => {
            let globals = JsonValue.object(scenario.globals ?? {});
            for (const [path, value] of Object.entries(cell.values)) {
                globals = Matrix.#with(globals, path.split("."), value);
            }

            return { cell, scenario: { ...scenario, globals: interaction.globals.parse(globals) } };
        });
    }

    /** Find the cell a scenario plays in by its globals, none without axes. */
    cellOf(scenario: Scenario): MatrixCell | undefined {
        // play outside any cell without axes
        const cells = this.cells();
        if (cells.length === 0) {
            return undefined;
        }

        // find the cell whose every value the scenario's globals hold
        const globals = JsonValue.object(scenario.globals ?? {});
        const found = cells.find((cell) =>
            Object.entries(cell.values).every(
                ([path, value]) => valueAt(globals, path.split(".")) === value,
            ),
        );

        return present(found, `the cell of scenario '${scenario.name}'`);
    }

    /** Write a sheet of each image the cells saved for a step, in a grid by the axes. */
    async sheet(scenario: Scenario, directory: string): Promise<string[]> {
        // list the PNG files any cell saved, by file name
        const { files } = testHost();
        const cells = this.cells();
        const columns = this.axes.at(-1)?.values.length ?? 1;
        const names = new Set<string>();
        for (const cell of cells) {
            const saved = join(directory, scenario.name, cell.name);
            if (await files.exists(saved)) {
                for (const entry of await files.readDirectory(saved)) {
                    if (entry.name.endsWith(".png")) {
                        names.add(entry.name);
                    }
                }
            }
        }

        // lay each file's cells out in a grid, sized by the first cell's picture
        const written: string[] = [];
        for (const name of [...names].toSorted()) {
            const pictures = await Promise.all(
                cells.map(async (cell) => {
                    const path = join(directory, scenario.name, cell.name, name);
                    const bytes = (await files.exists(path))
                        ? await files.readFile(path)
                        : undefined;

                    return { cell, bytes };
                }),
            );
            const first = present(
                pictures.find((picture) => picture.bytes !== undefined)?.bytes,
                `a cell's '${name}'`,
            );
            const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
            const width = view.getUint32(PNG_WIDTH_OFFSET);
            const height = view.getUint32(PNG_WIDTH_OFFSET + 4);
            const cellWidth = width + SHEET_GAP;
            const cellHeight = height + SHEET_LABEL + SHEET_GAP;
            const rows = Math.ceil(cells.length / columns);

            // draw each cell's label and picture, a missing one as its label alone
            const drawn = pictures.map(({ cell, bytes }, index) => {
                // place the cell by its index, row by row
                const x = (index % columns) * cellWidth + SHEET_GAP;
                const y = Math.floor(index / columns) * cellHeight + SHEET_GAP;
                const label = `<text x="${x}" y="${y + SHEET_LABEL - 8}" font-family="sans-serif" font-size="16">${cell.name}</text>`;
                const picture =
                    bytes === undefined
                        ? ""
                        : `<image x="${x}" y="${y + SHEET_LABEL}" width="${width}" height="${height}" href="data:image/png;base64,${bytes.toBase64()}"/>`;

                return label + picture;
            });
            const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${columns * cellWidth + SHEET_GAP}" height="${rows * cellHeight + SHEET_GAP}"><rect width="100%" height="100%" fill="#ffffff"/>${drawn.join("")}</svg>\n`;

            // write it beside the cells, named after the file
            const path = join(directory, scenario.name, name.replace(/\.png$/u, ".svg"));
            await files.writeTextFile(path, sheet);
            written.push(path);
        }

        return written;
    }

    /** Copy an object with a value at a path, making the objects on the way. */
    static #with(target: JsonObject, path: readonly string[], value: JsonValue): JsonObject {
        // replace the key, else descend into its object
        const [key = "", ...rest] = path;
        const next = target[key];
        const inner = next !== undefined && JsonValue.isObject(next) ? next : {};

        return { ...target, [key]: rest.length === 0 ? value : Matrix.#with(inner, rest, value) };
    }
}

/** Read the value at a path in an object, none where the path leads nowhere. */
function valueAt(target: JsonObject, path: readonly string[]): JsonValue | undefined {
    const [key = "", ...rest] = path;
    const next = target[key];

    // read the value at the last key, else descend into its object
    if (rest.length === 0 || next === undefined) {
        return next;
    } else if (JsonValue.isObject(next)) {
        return valueAt(next, rest);
    } else {
        return undefined;
    }
}

/** Read an axis value as JSON where it parses, such as `320`, else as text, such as `dark`. */
function valueOf(text: string): JsonValue {
    const parsed = JsonValue.parse(text);

    return parsed === undefined ? text : JsonValue.of(parsed);
}

/** Write an axis value in a cell's name: text as it is, anything else as JSON. */
function textOf(value: JsonValue): string {
    return typeof value === "string" ? value : JSON.stringify(value);
}
