import type { ObjectTableDisplay, ObjectType } from "@destack/object";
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
        fields?: readonly string[],
    ): Page {
        // add attached objects to the columns of the type
        const isNamed = display.fields !== undefined;
        const columns = frame.columns(type, display, fields);
        const attached = isNamed ? [] : frame.attached;

        // draw the columns' headings and each row's cells, one row a line
        const headings = [
            ...columns.map((column) => frame.heading(type, column)),
            ...attached.map((each) => frame.heading(type, each.attachment)),
        ];
        const cells = frame
            .rows(type, rows, columns)
            .map((drawn, index) => [
                ...drawn,
                ...attached.map((each) => frame.attachedCell(each, nth(rows, index))),
            ]);

        // skip empty columns
        const shown = headings.map(
            (_, index) => isNamed || cells.some((row) => row[index]?.text !== ""),
        );
        const place = columns.indexOf(Frame.title(type));
        const title =
            shown[place] === true ? shown.slice(0, place).filter(Boolean).length : undefined;
        const drawn = Grid.lines(
            headings.filter((_, index) => shown[index] === true),
            cells.map((row, index) => ({
                mark: frame.mark(type, nth(rows, index)),
                cells: row.filter((_, column) => shown[column] === true),
            })),
            frame.terminal,
            { title, isNamed },
        );
        const lines = rows.map((row, index) => ({
            key: Frame.key(row["id"]),
            depth: 0,
            row,
            text: drawn.lines[index] ?? "",
        }));

        return new Page(drawn.header, lines, frame.counted(rows, type, drawn.hidden));
    },
};
