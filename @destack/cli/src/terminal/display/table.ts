import { ObjectAppearance, type ObjectType, type ObjectTableDisplay } from "@destack/object";
import { type JsonObject, nth } from "@destack/schema";
import { Frame } from "../frame.ts";
import { Grid } from "../grid.ts";
import { Page } from "../page.ts";

/** A table drawn for a terminal: one row a line under dim headings. */
export const TablePage = {
    /** Draw a table as a page: its headings as the header, one line per row. */
    of(
        frame: Frame,
        rows: readonly JsonObject[],
        display: ObjectTableDisplay,
        type: ObjectType,
    ): Page {
        // put the identifier last, a long one only for a program, unless the display lists its columns
        const listed = Frame.columns(type, display);
        const isId = (column: string) => column === "id" && display.fields === undefined;
        const isKeyed =
            type.presentation.title === undefined ||
            rows.some((row) => ObjectAppearance.word(type, row) !== row["id"]);
        const isShown = !frame.terminal.isTerminal || isKeyed;
        const columns = [
            ...listed.filter((column) => !isId(column)),
            ...listed.filter((column) => isId(column) && isShown),
        ];
        const attached = display.fields === undefined ? frame.attached : [];

        // draw the columns' headings and each row's cells, one row a line
        const headings = [
            ...columns.map((column) => frame.heading(type, column)),
            ...attached.map((each) => frame.heading(type, each.attachment)),
        ];
        const cells = rows.map((row) => [
            ...frame.cells(type, row, columns),
            ...attached.map((each) => frame.attachedCell(each, row)),
        ]);

        // leave out a column no row has a value in, unless the display lists its columns
        const shown = headings.map(
            (_, index) =>
                display.fields !== undefined || cells.some((row) => row[index]?.text !== ""),
        );
        const drawn = Grid.lines(
            headings.filter((_, index) => shown[index] === true),
            cells.map((row, index) => ({
                mark: frame.mark(type, nth(rows, index)),
                cells: row.filter((_, column) => shown[column] === true),
            })),
            frame.terminal,
        );
        const lines = rows.map((row, index) => ({
            key: Frame.key(row["id"]),
            depth: 0,
            row,
            text: drawn.lines[index] ?? "",
        }));

        return new Page(drawn.header, lines, frame.counted(rows, type));
    },
};
