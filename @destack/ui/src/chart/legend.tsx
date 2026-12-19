import * as style from "@destack/style";
import { color, radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { createContext, createMemo, type JSX, omit, useContext } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The colors of a chart's series, in the order its series take them. */
export const CHART_PALETTE = [
    swatch.series1Mark,
    swatch.series2Mark,
    swatch.series3Mark,
    swatch.series4Mark,
    swatch.series5Mark,
] as const;

/** Read the series of the figure around, in palette order, none outside a figure. */
export const ChartSeriesContext = createContext<(() => readonly string[]) | null>(null);

/** Read the series of the legend item around, none outside one. */
const ItemContext = createContext<(() => string) | null>(null);

/** The styles of a chart's figure and legend. */
const styles = style.create({
    // stack the legend and the chart
    figure: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        minWidth: 0,
        margin: 0,
    },
    // set the items side by side, wrapping when narrow
    legend: {
        display: "flex",
        flexWrap: "wrap",
        columnGap: space[4],
        rowGap: space[1],
        margin: 0,
        padding: 0,
        listStyle: "none",
    },
    // set an item's key, label and value on one line
    item: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
    },
    // draw the key as a dot of its series' color
    key: (fill: string) => ({
        flexShrink: 0,
        inlineSize: "8px",
        blockSize: "8px",
        borderRadius: radius.full,
        backgroundColor: fill,
    }),
    label: {
        color: color.mutedForeground,
    },
    value: {
        fontWeight: weight.medium,
        fontVariantNumeric: "tabular-nums",
    },
});

/** The properties of a chart figure's part, its native element's attributes included. */
export type ChartFigureElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** Render a chart with its legend, its series colored in order for both. */
export function ChartFigure(
    properties: ChartFigureElementProperties & {
        /** The series, in the order they take the palette's colors. */
        readonly series: readonly string[];
    },
): JSX.Element {
    // refuse more series than the palette has colors
    const series = createMemo(() => {
        const { length } = properties.series;
        if (length > CHART_PALETTE.length) {
            throw new TypeError(
                `chart figure is invalid: has ${length} series, at most ${CHART_PALETTE.length}`,
            );
        }

        return properties.series;
    });
    const rest = omit(properties, "series");

    return (
        <ChartSeriesContext value={series}>
            {renderElement("figure", "chart-figure", rest, styles.figure)}
        </ChartSeriesContext>
    );
}

/** Render a figure's legend, its items side by side. */
export function ChartLegend(
    properties: ChartFigureElementProperties<HTMLUListElement>,
): JSX.Element {
    return renderElement("ul", "chart-legend", properties, styles.legend);
}

/** Render one series' legend item: its key, label and any value. */
export function ChartLegendItem(
    properties: ChartFigureElementProperties<HTMLLIElement> & {
        /** The series, as the figure lists it. */
        readonly series: string;
    },
): JSX.Element {
    const rest = omit(properties, "series");

    return (
        <ItemContext value={() => properties.series}>
            {renderElement("li", "chart-legend-item", rest, styles.item)}
        </ItemContext>
    );
}

/** Render the dot of the item's series, in the color the chart draws it in. */
export function ChartLegendKey(
    properties: ChartFigureElementProperties<HTMLSpanElement>,
): JSX.Element {
    // find the item's series in the figure's
    const series = useContext(ChartSeriesContext);
    const item = useContext(ItemContext);
    const fill = createMemo(() => {
        // refuse an item outside a figure, or of a series the figure does not list
        const index = item === null || series === null ? -1 : series().indexOf(item());
        const found = CHART_PALETTE[index];
        if (found === undefined) {
            throw new TypeError(
                `chart legend key is invalid: '${item?.() ?? ""}' is no series of its figure`,
            );
        }

        return found;
    });

    return renderElement("span", "chart-legend-key", { ...properties, "aria-hidden": "true" }, () =>
        styles.key(fill()),
    );
}

/** Render an item's label, such as "Done". */
export function ChartLegendLabel(
    properties: ChartFigureElementProperties<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "chart-legend-label", properties, styles.label);
}

/** Render an item's value, such as "4 · 80%". */
export function ChartLegendValue(
    properties: ChartFigureElementProperties<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "chart-legend-value", properties, styles.value);
}
