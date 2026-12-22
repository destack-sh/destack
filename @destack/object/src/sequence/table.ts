import { nth, present, type schema } from "@destack/schema";
import type { Hue } from "@destack/style";
import type { TextLine } from "./block.ts";
import { type TextAlign, TextValue } from "./rich.ts";
import type { TextState } from "./state.ts";

/** A table's value: its columns and header flags. */
export type TextTableValue = schema.Infer<typeof TextValue.table>;

/** A table's column. */
export type TextTableColumn = TextTableValue["columns"][number];

/** A table row read from lines. */
export interface TextTableRow {
    /** The row's line index. */
    readonly index: number;
    /** The cell line indexes by column identifier. */
    readonly cells: ReadonlyMap<string, number>;
}

/** The first and last index of the selected rows or columns. */
export interface TextTableStretch {
    /** The first index. */
    readonly first: number;
    /** The last index. */
    readonly last: number;
}

/** A table read from a text's lines: its value, rows and cells. */
export class TextTable {
    /** The table's line index. */
    readonly index: number;
    /** The index of the table's last line. */
    readonly last: number;
    /** The table's value. */
    readonly value: TextTableValue;
    /** The rows in order. */
    readonly rows: readonly TextTableRow[];

    /** Read the table at a line from its nested lines. */
    constructor(lines: readonly TextLine[], index: number) {
        // read the value, then walk the nested lines
        const table = lines[index];
        const value = TextValue.table.parse(table?.value);
        const depth = table?.depth ?? 0;
        const rows: { readonly index: number; readonly cells: Map<string, number> }[] = [];
        let at = index + 1;
        for (; at < lines.length && (lines[at]?.depth ?? 0) > depth; at += 1) {
            // start a row, else add a cell to the last row
            const line = lines[at];
            const row = rows.at(-1);
            if (line?.type === "tableRow" && line.depth === depth + 1) {
                rows.push({ index: at, cells: new Map() });
            } else if (
                line?.type === "tableCell" &&
                line.depth === depth + 2 &&
                row !== undefined
            ) {
                const cell = TextValue.tableCell.parse(line.value);
                row.cells.set(cell.column, at);
            }
        }
        this.index = index;
        this.last = at - 1;
        this.value = value;
        this.rows = rows;
    }

    /** Find the table around a line, undefined outside tables. */
    static around(lines: readonly TextLine[], index: number): TextTable | undefined {
        // walk up the line's ancestors to the nearest table
        let depth = lines[index]?.depth ?? 0;
        for (let at = index; at >= 0 && depth >= 0; at -= 1) {
            // take an enclosing table, else move up a level
            const line = lines[at];
            if (line !== undefined && line.depth <= depth && line.type === "table") {
                return new TextTable(lines, at);
            } else if (line !== undefined && line.depth <= depth) {
                depth = line.depth - 1;
            }
        }

        return undefined;
    }

    /** Find a cell line's row and column index. */
    place(index: number): { readonly row: number; readonly column: number } | undefined {
        // find the cell's row, then its column
        const row = this.rows.findIndex((each) => [...each.cells.values()].includes(index));
        const id = [...(this.rows[row]?.cells ?? [])].find(([, at]) => at === index)?.[0];
        const column = this.value.columns.findIndex((each) => each.id === id);

        return row === -1 || column === -1 ? undefined : { row, column };
    }

    /** Find the cell line at a row and column index, undefined for none. */
    cell(row: number, column: number): number | undefined {
        const id = this.value.columns[column]?.id;

        return id === undefined ? undefined : this.rows[row]?.cells.get(id);
    }

    /** Read the selected cell lines, or the caret's cell. */
    cells(state: TextState): readonly number[] {
        const keys = state.selectedCells();

        return keys.size > 0
            ? [...keys].map((key) => present(state.indexOf(key), `the cell '${key}'`))
            : [state.lineIndex(state.from())].filter((index) => this.place(index) !== undefined);
    }

    /** Read the first and last selected row. */
    rowsSelected(state: TextState): TextTableStretch {
        const rows = this.cells(state).map((index) => present(this.place(index), "a cell").row);

        return { first: Math.min(...rows), last: Math.max(...rows) };
    }

    /** Read the first and last selected column. */
    columnsSelected(state: TextState): TextTableStretch {
        const columns = this.cells(state).map(
            (index) => present(this.place(index), "a cell").column,
        );

        return { first: Math.min(...columns), last: Math.max(...columns) };
    }

    /** Read the text of the selected cells, row by row. */
    grid(state: TextState): string[][] {
        const rows = this.rowsSelected(state);
        const columns = this.columnsSelected(state);

        return this.rows.slice(rows.first, rows.last + 1).map((row) =>
            this.value.columns.slice(columns.first, columns.last + 1).map(({ id }) => {
                const cell = row.cells.get(id);

                return cell === undefined
                    ? ""
                    : state.characters(state.start(nth(state.current(), cell)), state.end(cell));
            }),
        );
    }

    /** Add a row before or after the selected rows, with an empty cell per column. */
    addRow(side: "before" | "after", state: TextState): void {
        state.edit(() => {
            // find the neighbor row and its depth
            const rows = this.rowsSelected(state);
            const row = nth(this.rows, side === "before" ? rows.first : rows.last);
            const line = nth(state.current(), row.index);

            // write the row and its cells, with the caret in the first
            const at = side === "before" ? state.start(line) - 1 : state.end(state.last(row.index));
            const cells = this.value.columns.map(({ id }) => ({
                node: {
                    type: "tableCell",
                    value: { column: id, background: null },
                    depth: line.depth + 1,
                },
            }));
            state.writeAt(at, [
                { node: { type: "tableRow", value: { background: null }, depth: line.depth } },
                ...cells,
            ]);
            state.select(at + 2);
        });
    }

    /** Add a column before or after the selected columns, with a cell per row. */
    addColumn(side: "before" | "after", id: string, state: TextState): void {
        state.edit(() => {
            // add the column to the value
            const columns = this.columnsSelected(state);
            const place = side === "before" ? columns.first : columns.last + 1;
            const column = { id, width: null, align: "start" as const, background: null };
            state.change(this.index, {
                ...this.value,
                columns: this.value.columns.toSpliced(place, 0, column),
            });

            // append an empty cell to each row, last row first
            for (const row of this.rows.toReversed()) {
                const depth = nth(state.current(), row.index).depth + 1;
                const at = state.end(state.last(row.index));
                state.writeAt(at, [
                    { node: { type: "tableCell", value: { column: id, background: null }, depth } },
                ]);
            }
        });
    }

    /** Duplicate the selected rows below the last one, with their cells' content. */
    duplicateRows(state: TextState): void {
        state.edit(() => {
            // copy every line from the first row to the last row's last nested line
            const rows = this.rowsSelected(state);
            const first = nth(this.rows, rows.first).index;
            const last = state.last(nth(this.rows, rows.last).index);
            const lines = state.current().slice(first, last + 1);

            // write the copies after the last row, with the caret in the first copied cell
            const at = state.end(last);
            state.writeAt(
                at,
                lines.flatMap((line) => state.spans(line)),
            );
            state.select(at + 2);
        });
    }

    /** Duplicate the selected columns after the last one, each under a new identifier. */
    duplicateColumns(ids: readonly string[], state: TextState): void {
        state.edit(() => {
            // add the copied columns to the value
            const columns = this.columnsSelected(state);
            const copied = this.value.columns.slice(columns.first, columns.last + 1);
            const added = copied.map((column, at) => ({ ...column, id: nth(ids, at) }));
            state.change(this.index, {
                ...this.value,
                columns: this.value.columns.toSpliced(columns.last + 1, 0, ...added),
            });

            // copy each row's cells of those columns to its end, last row first
            for (const row of this.rows.toReversed()) {
                const spans = copied.flatMap(({ id }, at) => {
                    // copy the cell's lines, its first line under the new column
                    const cell = row.cells.get(id);
                    const lines =
                        cell === undefined ? [] : state.current().slice(cell, state.last(cell) + 1);

                    return lines.flatMap((line, index) =>
                        state.spans(
                            index === 0
                                ? {
                                      ...line,
                                      value: {
                                          ...TextValue.tableCell.parse(line.value),
                                          column: nth(ids, at),
                                      },
                                  }
                                : line,
                        ),
                    );
                });
                state.writeAt(state.end(state.last(row.index)), spans);
            }
        });
    }

    /** Move a row before another, or after the last for the row count. */
    moveRow(from: number, to: number, state: TextState): void {
        state.edit(() => {
            // select the row's lines, then move them before the target row or past the table
            const row = nth(this.rows, from);
            const target = this.rows[to]?.index ?? this.last + 1;
            state.selectBlocks(row.index, row.index);
            state.moveTo(target);
        });
    }

    /** Move a column before another, or after the last for the column count. */
    moveColumn(from: number, to: number, state: TextState): void {
        // reorder the value's columns, which order every row's cells
        const moved = nth(this.value.columns, from);
        const rest = this.value.columns.toSpliced(from, 1);
        const place = to > from ? to - 1 : to;
        state.edit(() => {
            state.change(this.index, { ...this.value, columns: rest.toSpliced(place, 0, moved) });
        });
    }

    /** Clear the content of the selected cells, keeping the cells. */
    clear(state: TextState): void {
        state.edit(() => {
            // erase each cell's text and nested lines, last first
            for (const cell of this.cells(state).toSorted((left, right) => right - left)) {
                const start = state.start(nth(state.current(), cell));
                state.eraseAt(start, state.end(state.last(cell)));
            }
        });
    }

    /** Remove the selected rows. */
    removeRows(state: TextState): void {
        state.edit(() => {
            // erase from the first row's node to the last row's end
            const rows = this.rowsSelected(state);
            const from = state.start(nth(state.current(), nth(this.rows, rows.first).index)) - 1;
            const to = state.end(state.last(nth(this.rows, rows.last).index));
            state.eraseAt(from, to);
            state.select(Math.min(from + 2, state.length()));
        });
    }

    /** Remove the selected columns and their cells. */
    removeColumns(state: TextState): void {
        state.edit(() => {
            // erase the cells, last first
            const columns = this.columnsSelected(state);
            const removed = this.value.columns.slice(columns.first, columns.last + 1);
            const cells = this.rows
                .flatMap((row) => removed.map(({ id }) => row.cells.get(id)))
                .filter((cell) => cell !== undefined)
                .toSorted((left, right) => right - left);
            for (const cell of cells) {
                const start = state.start(nth(state.current(), cell));
                state.eraseAt(start - 1, state.end(state.last(cell)));
            }

            // remove the columns from the value
            state.change(this.index, {
                ...this.value,
                columns: this.value.columns.filter((column) => !removed.includes(column)),
            });
        });
    }

    /** Report whether the selected cells span whole rows, and whether whole columns. */
    extent(state: TextState): { readonly isRows: boolean; readonly isColumns: boolean } {
        // compare the selected stretch with the table's first and last row and column
        const rows = this.rowsSelected(state);
        const columns = this.columnsSelected(state);
        const isCells = state.selectedCells().size > 0;
        const isRows = columns.first === 0 && columns.last === this.value.columns.length - 1;
        const isColumns = rows.first === 0 && rows.last === this.rows.length - 1;

        return { isRows: isCells && isRows, isColumns: isCells && isColumns };
    }

    /** Read a cell's shown background: its own, else its column's, else its row's. */
    #background(row: TextTableRow, column: TextTableColumn, state: TextState): Hue | null {
        // read the cell's own, none for a missing cell
        const index = row.cells.get(column.id);
        const lines = state.current();
        const own =
            index === undefined
                ? null
                : TextValue.tableCell.parse(nth(lines, index).value).background;

        return (
            own ??
            column.background ??
            TextValue.tableRow.parse(nth(lines, row.index).value).background
        );
    }

    /** Read the shown backgrounds of the selected cells, each once. */
    backgrounds(state: TextState): ReadonlySet<Hue | null> {
        return new Set(
            this.cells(state).map((index) => {
                const { row, column } = present(this.place(index), "a cell");

                return this.#background(
                    nth(this.rows, row),
                    nth(this.value.columns, column),
                    state,
                );
            }),
        );
    }

    /** Paint the selected cells, storing whole rows and columns once for cells added later. */
    paint(background: Hue | null, state: TextState): void {
        // read the background each cell shows after
        const { isRows, isColumns } = this.extent(state);
        const selected = new Set(this.cells(state));
        const shown = new Map(
            this.rows.flatMap((row) =>
                this.value.columns.flatMap((column) => {
                    const index = row.cells.get(column.id);
                    const hue = this.#background(row, column, state);

                    return index === undefined
                        ? []
                        : [[index, selected.has(index) ? background : hue] as const];
                }),
            ),
        );

        // paint whole columns, and clear one around a cell that shows none
        const columns = this.value.columns.map((column) => {
            // read the column's cells
            const cells = this.rows.flatMap((row) => row.cells.get(column.id) ?? []);
            const isWhole = isColumns && !isRows && cells.some((index) => selected.has(index));
            const isCleared = cells.some((index) => shown.get(index) === null);

            return isWhole
                ? { ...column, background }
                : isCleared
                  ? { ...column, background: null }
                  : column;
        });

        // write the columns, then each row and its cells
        state.edit(() => {
            state.change(this.index, { ...this.value, columns });

            // paint whole rows, and clear one around a cell that shows none
            for (const row of this.rows) {
                // read the row's cells and its next background
                const cells = [...row.cells.values()];
                const line = TextValue.tableRow.parse(nth(state.current(), row.index).value);
                const isWhole = isRows && cells.some((index) => selected.has(index));
                const isCleared = cells.some((index) => shown.get(index) === null);
                const hue = isWhole ? background : isCleared ? null : line.background;

                // write the row where it changes
                if (hue !== line.background) {
                    state.change(row.index, { background: hue });
                }

                // paint each cell that shows another background than its column and row
                for (const column of columns.filter(({ id }) => row.cells.has(id))) {
                    const index = present(row.cells.get(column.id), "the column's cell");
                    const cell = TextValue.tableCell.parse(nth(state.current(), index).value);
                    const next = shown.get(index) ?? null;
                    const own = next === (column.background ?? hue) ? null : next;

                    // write the cell where it changes
                    if (own !== cell.background) {
                        state.change(index, { ...cell, background: own });
                    }
                }
            }
        });
    }

    /** Turn the header row or column on or off. */
    header(edge: "row" | "column", isHeader: boolean, state: TextState): void {
        const value =
            edge === "row"
                ? { ...this.value, hasHeaderRow: isHeader }
                : { ...this.value, hasHeaderColumn: isHeader };
        state.change(this.index, value);
    }

    /** Align the text of the selected columns. */
    align(align: TextAlign, state: TextState): void {
        const columns = this.columnsSelected(state);
        state.change(this.index, {
            ...this.value,
            columns: this.value.columns.map((column, place) =>
                place >= columns.first && place <= columns.last ? { ...column, align } : column,
            ),
        });
    }

    /** Set a column's width in CSS pixels, null for an equal share. */
    resize(column: string, width: number | null, state: TextState): void {
        state.change(this.index, {
            ...this.value,
            columns: this.value.columns.map((each) =>
                each.id === column ? { ...each, width } : each,
            ),
        });
    }

    /** Move the caret to the next or previous cell, adding a row after the last. */
    step(by: 1 | -1, state: TextState): void {
        // find the next or previous cell in reading order
        const place = present(this.place(state.lineIndex(state.from())), "the caret's cell");
        const count = this.value.columns.length;
        const order = place.row * count + place.column + by;
        const cell = this.cell(Math.floor(order / count), order % count);

        // enter it, else add a row
        if (cell !== undefined && order >= 0) {
            state.select(state.start(nth(state.current(), cell)), state.end(cell));
        } else if (by === 1) {
            this.addRow("after", state);
        }
    }

    /** Fill cells from the caret's cell with a grid, adding rows as needed. */
    fill(grid: readonly (readonly string[])[], state: TextState): void {
        state.edit(() => {
            // add the missing rows
            const start = present(this.place(state.lineIndex(state.from())), "the caret's cell");
            for (let row = this.rows.length; row < start.row + grid.length; row += 1) {
                this.addRow("after", state);
            }

            // write each cell's text, last first
            const filled = present(state.table(), "the filled table");
            const cells = grid
                .flatMap((row, rowAt) =>
                    row.map((text, columnAt) => ({
                        cell: filled.cell(start.row + rowAt, start.column + columnAt),
                        text,
                    })),
                )
                .filter(({ cell }) => cell !== undefined)
                .toSorted((left, right) => (right.cell ?? 0) - (left.cell ?? 0));
            for (const { cell, text } of cells) {
                const index = present(cell, "a filled cell");
                const from = state.start(nth(state.current(), index));
                state.eraseAt(from, state.end(index));
                state.writeAt(from, [{ text }]);
            }
        });
    }
}
