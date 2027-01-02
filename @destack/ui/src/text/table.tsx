import { present } from "@destack/schema";
import type { Hue } from "@destack/style";
import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { direction, text } from "@destack/theme/text";
import { color, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, Show, useContext, useLocale } from "@destack/view";
import { media } from "@destack/style/media.stylex";
import { Table, TableBody, TableCell, TableHead, TableRow } from "../table/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextFlow, TextLine, textStyles } from "./flow.tsx";

/** The narrowest a person drags a column, about four letters and the cell's padding. */
const COLUMN_WIDTH = 64;

/** The styles of table blocks. */
const styles = style.create({
    // share the width equally, so columns keep still while a person types
    table: { tableLayout: "fixed" },
    // a table cell with hairlines and wrapping text
    cell: {
        height: "auto",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        position: "relative",
        verticalAlign: "top",
        whiteSpace: "normal",
    },
    // a cell being edited, whose line breaks are characters
    editedCell: {
        whiteSpace: "pre-wrap",
    },
    // a bar at a column's end edge that resizes it
    resize: {
        position: "absolute",
        insetBlock: `calc(-1 * ${stroke.border})`,
        insetInlineEnd: `calc(-1 * ${space[1]})`,
        inlineSize: space[2],
        zIndex: 1,
        cursor: "col-resize",
        touchAction: "none",
        backgroundImage: {
            default: null,
            ":hover": {
                default: null,
                [media.hover]: `linear-gradient(${swatch.accentMark}, ${swatch.accentMark})`,
            },
        },
        backgroundSize: `${stroke.ring} 100%`,
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
    },
    // a header cell on a muted background
    head: {
        paddingBlock: space[2],
        backgroundColor: color.muted,
        color: color.foreground,
        fontWeight: weight.medium,
    },
    width: (pixels: number) => ({
        inlineSize: `${String(pixels)}px`,
    }),
    // keep a row's background still under the pointer
    row: {
        backgroundColor: "transparent",
    },
    // a selected cell, square under the accent
    selectedCell: {
        borderRadius: 0,
    },
    // a ring on the selected range's outer sides, over the lines between cells
    edges: (shadow: string) => ({
        "::after": {
            content: "''",
            position: "absolute",
            inset: `calc(-1 * ${stroke.border})`,
            zIndex: 1,
            boxShadow: shadow,
            pointerEvents: "none",
        },
    }),
    align: (align: string) => ({
        textAlign: align,
    }),
});

/** Render a table: its rows, a cell per column, and its headers. */
export function TextTableBlock(properties: TextBlockProperties): JSX.Element {
    // read the columns, the headers and the reveal
    const { reveal, editing, onValueChange } = useContext(TextContext);
    const table = () => TextValue.table.parse(properties.block.value);
    const locale = useLocale();
    const [drag, setDrag] = createSignal<
        { readonly id: string; readonly width: number } | undefined
    >(undefined, { ownedWrite: true });
    const columns = () => {
        // show a column at its width during a drag
        const resized = drag();

        return resized === undefined
            ? table().columns
            : table().columns.map((column) =>
                  column.id === resized.id ? { ...column, width: resized.width } : column,
              );
    };

    // resize a column by dragging its end edge
    const resize = (event: PointerEvent, id: string) => {
        // take a primary press in an edited table
        const change = onValueChange();
        const cell =
            event.currentTarget instanceof HTMLElement ? event.currentTarget.parentElement : null;
        if (change === undefined || cell === null || event.button !== 0) {
            return;
        }
        event.preventDefault();

        // measure the cell where the press starts
        const start = event.clientX;
        const width = cell.getBoundingClientRect().width;
        const widthAt = (x: number) => Math.max(COLUMN_WIDTH, Math.round(width + x - start));

        // follow the pointer until it lifts
        const page = cell.ownerDocument;
        const controller = new AbortController();
        const { signal } = controller;
        page.addEventListener(
            "pointermove",
            (move) => setDrag({ id, width: widthAt(move.clientX) }),
            { signal },
        );
        page.addEventListener(
            "pointerup",
            (lift) => {
                controller.abort();
                setDrag(undefined);
                change(properties.block, {
                    ...table(),
                    columns: table().columns.map((column) =>
                        column.id === id ? { ...column, width: widthAt(lift.clientX) } : column,
                    ),
                });
            },
            { signal },
        );
        page.addEventListener(
            "pointercancel",
            () => {
                controller.abort();
                setDrag(undefined);
            },
            { signal },
        );
    };

    // check whether a cell is selected, none outside the table
    const isCellSelected = (row: number, column: number) => {
        // find the cell at the row and column
        const line = properties.block.blocks[row];
        const id = columns()[column]?.id;
        const cell = line?.blocks.find(
            (each) => TextValue.tableCell.parse(each.value).column === id,
        );

        return cell !== undefined && editing.isSelected(cell);
    };

    // ring the outer sides of the selected range
    const edgesOf = (row: number, column: number) => {
        // read the sides in reading order
        const isRtl = locale().direction === "rtl";
        const [left, right] = isRtl ? [column + 1, column - 1] : [column - 1, column + 1];

        // ring each side whose neighbour is not selected
        const sides = [
            !isCellSelected(row - 1, column) && `inset 0 ${stroke.ring} 0 0`,
            !isCellSelected(row + 1, column) && `inset 0 calc(-1 * ${stroke.ring}) 0 0`,
            !isCellSelected(row, left) && `inset ${stroke.ring} 0 0 0`,
            !isCellSelected(row, right) && `inset calc(-1 * ${stroke.ring}) 0 0 0`,
        ].filter((side) => side !== false);

        return sides.map((side) => `${side} ${swatch.accentSolid}`).join(", ") || "none";
    };

    // fade the rows in as the text reveals
    const revealed = () => (reveal.isWaiting() || reveal.isFading()) && textStyles.fading;

    return (
        <div data-framed="" {...editing.attributes(properties.block)}>
            <Table xstyle={styles.table}>
                <colgroup>
                    <For each={columns()} keyed={(column) => column.id}>
                        {(column) => <col {...style.attrs(widthOf(column().width))} />}
                    </For>
                </colgroup>
                <TableBody>
                    <For each={properties.block.blocks} keyed={(row) => row.key}>
                        {(row, rowIndex) => (
                            <TableRow
                                {...editing.attributes(row())}
                                xstyle={[
                                    styles.row,
                                    revealed(),
                                    tintOf(TextValue.tableRow.parse(row().value).background),
                                ]}
                            >
                                <For each={columns()} keyed={(column) => column.id}>
                                    {(column, columnIndex) => {
                                        // find the cell, and whether it is a header
                                        const cell = () =>
                                            row().blocks.find(
                                                (each) =>
                                                    TextValue.tableCell.parse(each.value).column ===
                                                    column().id,
                                            );
                                        // read the current cell, which each edit renews
                                        const filled = () => present(cell(), "the cell");
                                        const isSelected = () => {
                                            const shown = cell();

                                            return shown !== undefined && editing.isSelected(shown);
                                        };
                                        const isHeader = () =>
                                            (table().hasHeaderRow && rowIndex() === 0) ||
                                            (table().hasHeaderColumn && columnIndex() === 0);
                                        const cellTint = () => {
                                            const shown = cell();

                                            return shown === undefined
                                                ? null
                                                : tintOf(
                                                      TextValue.tableCell.parse(shown.value)
                                                          .background,
                                                  );
                                        };
                                        const look = () => [
                                            text.sm,
                                            styles.cell,
                                            editing.isEditing && styles.editedCell,
                                            isHeader() && styles.head,
                                            styles.align(column().align),
                                            tintOf(column().background),
                                            cellTint(),
                                            isSelected() && [
                                                textStyles.selected,
                                                styles.selectedCell,
                                                styles.edges(edgesOf(rowIndex(), columnIndex())),
                                            ],
                                        ];
                                        const content = () => (
                                            <>
                                                <Show when={cell() !== undefined}>
                                                    <TextLine
                                                        block={filled()}
                                                        element="div"
                                                        xstyle={direction.row}
                                                    />
                                                    <TextFlow blocks={filled().blocks} />
                                                </Show>

                                                {/* Column edge, resizing while editing */}
                                                <Show
                                                    when={
                                                        rowIndex() === 0 &&
                                                        editing.isEditing &&
                                                        onValueChange() !== undefined
                                                    }
                                                >
                                                    <div
                                                        aria-hidden="true"
                                                        contenteditable="false"
                                                        data-slot="text-table-resize"
                                                        onPointerDown={(event) =>
                                                            resize(event, column().id)
                                                        }
                                                        {...style.attrs(styles.resize)}
                                                    />
                                                </Show>
                                            </>
                                        );

                                        return (
                                            <Show
                                                when={isHeader()}
                                                fallback={
                                                    <TableCell xstyle={look()}>
                                                        {content()}
                                                    </TableCell>
                                                }
                                            >
                                                <TableHead
                                                    scope={
                                                        table().hasHeaderRow && rowIndex() === 0
                                                            ? "col"
                                                            : "row"
                                                    }
                                                    xstyle={look()}
                                                >
                                                    {content()}
                                                </TableHead>
                                            </Show>
                                        );
                                    }}
                                </For>
                            </TableRow>
                        )}
                    </For>
                </TableBody>
            </Table>
        </div>
    );
}

/** Read a background tint style, none without a hue. */
function tintOf(background: Hue | null): style.Styles {
    return background === null ? null : textStyles.tinted(swatches[background].tint);
}

/** Read a column's width style, none for an equal share. */
function widthOf(width: number | null): style.Styles {
    return width === null ? null : styles.width(width);
}
