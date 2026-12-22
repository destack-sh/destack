import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { media } from "@destack/style/media.stylex";
import { color, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The styles of a table and its elements. */
const styles = style.create({
    container: {
        position: "relative",
        width: "100%",
        overflowX: "auto",
    },
    table: {
        fontVariantNumeric: "tabular-nums",
        width: "100%",
        borderCollapse: "collapse",
        captionSide: "bottom",
    },
    footer: {
        backgroundColor: `color-mix(in oklab, ${color.muted} 50%, transparent)`,
        fontWeight: weight.medium,
    },
    row: {
        borderBottomStyle: "solid",
        // end the body without a line, which its frame or the page draws
        borderBottomWidth: {
            default: stroke.border,
            ":is(tbody:not(:has(~ tfoot)) > :last-child)": 0,
        },
        borderBottomColor: color.border,
        backgroundColor: {
            default: "transparent",
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${color.muted} 50%, transparent)`,
            },
        },
    },
    head: {
        height: size[3],
        paddingInline: space[3],
        textAlign: "start",
        verticalAlign: "middle",
        whiteSpace: "nowrap",
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    cell: {
        height: size[3],
        paddingBlock: space[2],
        paddingInline: space[3],
        verticalAlign: "middle",
        whiteSpace: "nowrap",
    },
    caption: {
        marginTop: space[4],
        color: color.mutedForeground,
    },
});

/** The styles of a control in a table's cell, reading as the cell's text under its heading. */
export const tableControl = style.create({
    cell: {
        justifyContent: "flex-start",
        marginInlineStart: `calc(-1 * ${space[2]})`,
        fontWeight: weight.regular,
    },
});

/** The properties of an element of a table, the native element's attributes included. */
export type TableElementProperties<Attributes> = Omit<Attributes, "class"> & ElementProperties;

/** Return the StyleX styles of a table, for a table inside another scroller. */
export function tableStyle(): style.Styles {
    return [text.sm, styles.table];
}

/** Render a native table that scrolls sideways when wider than its container. */
export function Table(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableElement>>,
): JSX.Element {
    return (
        <div data-slot="table-container" {...style.attrs(styles.container)}>
            {renderElement("table", "table", properties, tableStyle())}
        </div>
    );
}

/** Render the header rows of a table. */
export function TableHeader(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableSectionElement>>,
): JSX.Element {
    return renderElement("thead", "table-header", properties, null);
}

/** Render the body rows of a table. */
export function TableBody(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableSectionElement>>,
): JSX.Element {
    return renderElement("tbody", "table-body", properties, null);
}

/** Render the footer rows of a table, such as totals. */
export function TableFooter(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableSectionElement>>,
): JSX.Element {
    return renderElement("tfoot", "table-footer", properties, styles.footer);
}

/** Render a row of a table. */
export function TableRow(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableRowElement>>,
): JSX.Element {
    return renderElement("tr", "table-row", properties, [styles.row, transition.hover]);
}

/** Render a header cell that names its column or row. */
export function TableHead(
    properties: TableElementProperties<JSX.ThHTMLAttributes<HTMLTableCellElement>>,
): JSX.Element {
    return renderElement("th", "table-head", properties, [text.xs, styles.head]);
}

/** Render a data cell. */
export function TableCell(
    properties: TableElementProperties<JSX.TdHTMLAttributes<HTMLTableCellElement>>,
): JSX.Element {
    return renderElement("td", "table-cell", properties, styles.cell);
}

/** Render the caption that names a table. */
export function TableCaption(
    properties: TableElementProperties<JSX.HTMLAttributes<HTMLTableCaptionElement>>,
): JSX.Element {
    return renderElement("caption", "table-caption", properties, styles.caption);
}
