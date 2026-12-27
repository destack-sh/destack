import { GAP, INDENT, MARGIN, type Terminal } from "./terminal.ts";
import { Cell } from "./cell.ts";

/** The width a terminal is taken to have when it reports none: 80, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The narrowest a column shrinks to before columns hide. */
const MINIMUM_CELL = 8;

/** The narrowest width of the first column before other columns hide: three cells. */
const NAME_MINIMUM = 3 * MINIMUM_CELL;

/** The column standing in for hidden ones, as DuckDB elides them. */
const ELISION = "…";

/** Columns of cells fitted to a terminal's width, under a header ruled off. */
export const Grid = {
    /** Draw cells as lines under a dim header, each after its mark, fitted to the terminal. */
    lines(
        header: readonly string[],
        rows: readonly { readonly mark: string; readonly cells: readonly Cell[] }[],
        terminal: Pick<Terminal, "style" | "columns">,
    ): { readonly header: readonly string[]; readonly lines: readonly string[] } {
        // size each column to its widest text, then fit them to the terminal, the last one shown
        const widths = header.map((name, index) =>
            Math.max(
                Cell.width(name),
                ...rows.map(({ cells }) => Cell.width(cells[index]?.text ?? "")),
            ),
        );
        const available = (terminal.columns ?? DEFAULT_COLUMNS) - INDENT.length;
        const shown = Grid.fit(widths, available, header.length - 1);
        const isHiding = shown.length < header.length;

        // draw each row after its mark, with an elision column when columns hide
        const dim = (text: string) => terminal.style("dim", text);
        const line = (mark: string, cells: readonly string[]) =>
            `${MARGIN}${mark}${MARGIN}${[...cells, ...(isHiding ? [dim(ELISION)] : [])].join(GAP)}`.trimEnd();
        const headings = shown.map((index) => {
            // align the header with its column's values
            const align = rows[0]?.cells[index]?.align ?? "start";
            const cell = { ...Cell.plain(header[index] ?? ""), align };

            return dim(Cell.fit(cell, widths[index] ?? 0));
        });

        return {
            header: [line(" ", headings)],
            lines: rows.map(({ mark, cells }) =>
                line(
                    mark,
                    shown.map((index) =>
                        Cell.fit(cells[index] ?? Cell.plain(""), widths[index] ?? 0),
                    ),
                ),
            ),
        };
    },

    /** Pick the columns that fit a width. */
    fit(widths: number[], available: number, fixed: number): number[] {
        // measure the shown columns with their gaps and any elision column
        let shown = widths.map((_, index) => index);
        const total = () =>
            shown.reduce((sum, index) => sum + (widths[index] ?? 0), 0) +
            GAP.length * (shown.length - 1) +
            (shown.length < widths.length ? GAP.length + ELISION.length : 0);
        // find the widest column above its minimum
        const widest = (indices: readonly number[]) =>
            indices.reduce<number | undefined>(
                (best, index) =>
                    (widths[index] ?? 0) > (index === 0 ? NAME_MINIMUM : MINIMUM_CELL) &&
                    (best === undefined || (widths[index] ?? 0) > (widths[best] ?? 0))
                        ? index
                        : best,
                undefined,
            );

        // shrink until the columns fit
        while (total() > available) {
            const narrowable = shown.filter((index) => index !== fixed);
            const narrowed = widest(narrowable);
            const hidden = narrowable.findLast((index) => index !== 0);
            // narrow the widest column
            if (narrowed !== undefined) {
                widths[narrowed] = (widths[narrowed] ?? 0) - 1;
            }
            // else hide the last middle column
            else if (hidden !== undefined) {
                shown = shown.filter((index) => index !== hidden);
            }
            // else narrow the first column to a cell
            else if ((widths[0] ?? 0) > MINIMUM_CELL) {
                widths[0] = (widths[0] ?? 0) - 1;
            }
            // else stop
            else {
                break;
            }
        }

        return shown;
    },
};
