import * as charts from "@tanstack/charts";

/** The gap between a legend's entries in pixels, two steps of the theme's space. */
const ITEM_GAP = 16;

/** The size of a legend's text in pixels to lay out its entries, the theme's extra small text. */
const LABEL_SIZE = 12;

/** The width and height of a legend's dot in pixels, as a tag's dot. */
const DOT_SIZE = 8;

/** The gap between a legend's dot and its label in pixels. */
const DOT_GAP = 6;

/** Render a legend of a chart's colors, its entries side by side from the start. */
export function colorLegend<Value extends charts.ChartKey = charts.ChartKey>(
    options: charts.ColorLegendOptions<Value> = {},
): charts.ChartColorLegend {
    return charts.colorLegend({
        items: charts.colorLegendItems({
            justify: "start",
            gap: ITEM_GAP,
            label: { fontSize: LABEL_SIZE },
            indicator: { width: DOT_SIZE, height: DOT_SIZE, gap: DOT_GAP },
        }),
        ...options,
    });
}
