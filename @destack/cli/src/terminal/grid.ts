import { GAP, INDENT, MARGIN, type Terminal } from "./terminal.ts";
import { Cell } from "./cell.ts";

/** The width of a terminal that reports none: 80, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The narrowest a column shrinks to. */
const MINIMUM_CELL = 8;

/** How columns give way to a narrow terminal. */
export interface GridFitting {
    /** The index of the title, the one column a list cuts, absent where no row has one. */
    readonly title: number | undefined;
    /** Whether a person names the columns, which then all show. */
    readonly isNamed: boolean;
}

/** Columns of cells fitted to a terminal's width, under a header ruled off. */
export const Grid = {
    /** Draw cells as lines under a dim header, each after its mark, fitted to the terminal. */
    lines(
        header: readonly string[],
        rows: readonly { readonly mark: string; readonly cells: readonly Cell[] }[],
        terminal: Pick<Terminal, "style" | "columns">,
        fitting: GridFitting,
    ): {
        readonly header: readonly string[];
        readonly lines: readonly string[];
        readonly hidden: number;
    } {
        // size each column to its widest text, then fit them to the terminal
        const widths = header.map((name, index) =>
            Math.max(
                Cell.width(name),
                ...rows.map(({ cells }) => Cell.width(cells[index]?.text ?? "")),
            ),
        );
        const available = (terminal.columns ?? DEFAULT_COLUMNS) - INDENT.length;
        const fitted = Grid.fit(widths, available, fitting);
        const shown = fitted.flatMap((width, index) => (width === 0 ? [] : [index]));

        // draw each row after its mark
        const dim = (text: string) => terminal.style("dim", text);
        const headings = shown.map((index) => {
            // align the header with its column's values
            const align = rows[0]?.cells[index]?.align ?? "start";
            const cell = { ...Cell.plain(header[index] ?? ""), align };

            return dim(Cell.fit(cell, fitted[index] ?? 0));
        });

        return {
            header: [line(" ", headings)],
            lines: rows.map(({ mark, cells }) =>
                line(
                    mark,
                    shown.map((index) =>
                        Cell.fit(cells[index] ?? Cell.plain(""), fitted[index] ?? 0),
                    ),
                ),
            ),
            hidden: header.length - shown.length,
        };
    },

    /** Fit columns into a width: the title cut to half at least, any other whole or of width 0. */
    fit(
        widths: readonly number[],
        available: number,
        { title, isNamed }: GridFitting,
    ): readonly number[] {
        // narrow the columns of the person
        if (isNamed) {
            return narrow(widths, available);
        }

        // reserve the first columns and half the width for the title
        const place = title ?? -1;
        const natural = widths[place] ?? 0;
        const least = Math.min(natural, Math.floor(available / 2));
        let used = -GAP.length;
        const reserve = (width: number) => {
            used += width === 0 ? 0 : width + GAP.length;

            return width;
        };
        const before = widths.slice(0, Math.max(0, place)).map(reserve);
        reserve(least);

        // add each later column that fits
        const after = widths
            .slice(place + 1)
            .map((width) => (used + GAP.length + width <= available ? reserve(width) : 0));
        const rest = Math.max(0, available - used);

        return [
            ...before,
            ...(title === undefined ? [] : [Math.min(natural, least + rest)]),
            ...after,
        ];
    },
};

/** Write the cells of a line after its mark. */
function line(mark: string, cells: readonly string[]): string {
    return `${MARGIN}${mark}${MARGIN}${cells.join(GAP)}`.trimEnd();
}

/** Narrow the widest column until all of them fit, none below its minimum. */
function narrow(widths: readonly number[], available: number): number[] {
    // measure what the widths exceed
    const narrowed = [...widths];
    const gaps = GAP.length * (widths.length - 1);
    let excess = narrowed.reduce((sum, width) => sum + width, gaps) - available;
    for (; excess > 0; excess -= 1) {
        const widest = Math.max(...narrowed);
        if (widest <= MINIMUM_CELL) {
            break;
        }
        narrowed[narrowed.indexOf(widest)] = widest - 1;
    }

    return narrowed;
}
