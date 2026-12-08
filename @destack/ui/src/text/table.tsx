import type { Hue } from "@destack/style";
import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useContext } from "@destack/view";
import { Table, TableBody, TableCell, TableHead, TableRow } from "../table/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextFlow, TextLine, textStyles } from "./flow.tsx";

/** The styles of table blocks. */
const styles = style.create({
    // a table cell with hairlines and wrapping text
    cell: {
        height: "auto",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        verticalAlign: "top",
        whiteSpace: "normal",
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
    // a selected cell, with the accent over its background and a ring
    selectedCell: {
        borderRadius: 0,
        boxShadow: `inset 0 0 0 ${stroke.ring} ${swatch.accentSolid}`,
    },
    align: (align: string) => ({
        textAlign: align,
    }),
});

/** Render a table: its rows, a cell per column, and its headers. */
export function TextTableBlock(properties: TextBlockProperties): JSX.Element {
    // read the columns, the headers and the reveal
    const { reveal, editing } = useContext(TextContext);
    const table = () => TextValue.table.parse(properties.block.value);
    const columns = () => table().columns;
    const revealed = () => (reveal.isWaiting() || reveal.isFading()) && textStyles.fading;

    return (
        <div data-framed="" {...editing.attributes(properties.block)}>
            <Table>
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
                                            isHeader() && styles.head,
                                            styles.align(column().align),
                                            tintOf(column().background),
                                            cellTint(),
                                            isSelected() && [
                                                textStyles.selected,
                                                styles.selectedCell,
                                            ],
                                        ];
                                        const content = () => (
                                            <Show when={cell()}>
                                                {(shown) => (
                                                    <>
                                                        <TextLine block={shown()} element="div" />
                                                        <TextFlow blocks={shown().blocks} />
                                                    </>
                                                )}
                                            </Show>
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
                                                <TableHead xstyle={look()}>{content()}</TableHead>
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
