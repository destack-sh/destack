import { t } from "@destack/locale";
import type { ValueType } from "@destack/object";
import { Duration, type JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, useLocale } from "@destack/view";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import { areaY, barY, Chart, chartAxis, chartMark, defineChart, lineY } from "../chart/index.ts";
import { stack } from "../chart/module/stack.ts";
import { ruleX } from "../chart/module/rule.ts";
import { scaleBand } from "../chart/module/scales/band.ts";
import { scaleLinear } from "../chart/module/scales/linear.ts";
import { scalePoint } from "../chart/module/scales/point.ts";
import { tooltip } from "../chart/module/tooltip.ts";
import { writeValue } from "../value-field/index.ts";
import { fade } from "./selection.ts";

/** The least height of a chart over time in pixels: a line with two labels. */
const LEAST_HEIGHT = 64;
/** The most height of a chart over time in pixels, the kit's default. */
const MOST_HEIGHT = 320;
/** An hour in milliseconds, the least step between the lines of durations. */
const HOUR = Duration.milliseconds({ hours: 1 });

/** The styles of a chart over time. */
const styles = style.create({
    // fill the room around the chart
    time: {
        flexGrow: 1,
        flexBasis: 0,
        minBlockSize: `${String(LEAST_HEIGHT)}px`,
        overflow: "hidden",
    },
});

/** What a chart measures of a period, or of one group in it. */
export interface ObjectChartPoint {
    /** The first day of the period, as an axis writes it. */
    readonly period: string;
    /** Whether today is in the period. */
    readonly isCurrent: boolean;
    /** Whether no object is in the period, whatever a running total is. */
    readonly isEmpty: boolean;
    /** The title of the group, empty without one. */
    readonly group: string;
    /** The color of the group, else of the first series. */
    readonly fill: string;
    /** The number of objects, or the total. */
    readonly value: number;
    /** The first and last value of the field in the period. */
    readonly range: readonly [start: JsonValue, end: JsonValue];
}

/** How points draw: bars, lines, areas, or a small area without axes. */
export type ObjectChartPlotForm = "bar" | "line" | "area" | "trend";

/** Render points over time, as high as the space around allows. */
export function ObjectChartPlot(properties: {
    /** The points, the latest last. */
    readonly points: readonly ObjectChartPoint[];
    /** The accessible name. */
    readonly label: string;
    /** How the points draw. */
    readonly form: ObjectChartPlotForm;
    /** The type of the values, absent for counts. */
    readonly type?: ValueType | undefined;
    /** The period a person selected. */
    readonly selected?: string | undefined;
    /** Handle a period a person presses, absent for one without objects. */
    readonly onSelect?: (point: ObjectChartPoint | undefined) => void;
}): JSX.Element {
    // fill the height around the chart
    const [element, setElement] = createSignal<HTMLElement>();
    const [height, setHeight] = createSignal(LEAST_HEIGHT, { ownedWrite: true });
    createResizeObserver(element, (rectangle) => {
        const fitting = Math.max(LEAST_HEIGHT, Math.floor(rectangle.height));
        setHeight(Math.min(MOST_HEIGHT, fitting));
    });

    // draw the points
    const locale = useLocale();
    const isBars = () => properties.form === "bar";
    const isTrend = () => properties.form === "trend";
    const groups = () => new Map(properties.points.map(({ group, fill }) => [group, fill]));
    const isSplit = () => groups().size > 1;
    const isStacked = () => isBars() || (properties.form === "area" && isSplit());
    const marks = () => {
        // read the points and mark a selected period
        const { points, selected } = properties;
        const channels = { x: "period", y: "value", color: "group" } as const;
        const rules =
            selected === undefined
                ? []
                : [ruleX([selected], { ...chartMark.rule, stroke: color.foreground })];

        // stack bars, faint beside a selected period
        if (isBars()) {
            const fill = (point: ObjectChartPoint) =>
                selected === undefined || selected === point.period ? point.fill : fade(point.fill);

            return [barY(points, { ...channels, ...chartMark.stackedBar, fill })];
        }
        // stack the areas of groups
        else if (isStacked()) {
            const layout = stack();

            return [areaY(points, { ...channels, ...chartMark.stackedArea, layout }), ...rules];
        }
        // draw lines, one of them over an area
        else {
            const line = lineY(points, { ...channels, z: "group" });

            return properties.form === "line"
                ? [line, ...rules]
                : [areaY(points, { ...channels, ...chartMark.area }), line, ...rules];
        }
    };

    // label the first period, the current one and the last
    const ends = () =>
        properties.points
            .filter(
                ({ isCurrent }, index, { length }) =>
                    isCurrent || index === 0 || index === length - 1,
            )
            .map(({ period }) => period);

    // write a value with the unit
    const written = () => {
        const { type } = properties;
        const localization = locale();

        return (value: number) =>
            type === undefined || value === 0
                ? localization.number(value)
                : writeValue(type, value, localization);
    };

    // draw every point, with axes except for a trend
    const definition = () => {
        // read the points once
        const write = written();
        const { points, type } = properties;
        const isGrouped = isSplit();

        // space the lines in whole objects or hours
        const lines = chartAxis.lines(
            isStacked() ? heightsOf(points) : points.map(({ value }) => value),
            type === undefined ? 1 : type.kind === "duration" ? HOUR : undefined,
        );

        return defineChart({
            marks: marks(),
            color: { domain: [...groups().keys()], range: [...groups().values()] },
            scales: {
                x: {
                    scale: isBars() ? () => scaleBand().padding(0.3) : () => scalePoint(),
                    axis: isTrend() ? false : chartAxis.ends(ends()),
                },
                y: {
                    scale: scaleLinear([lines[0] ?? 0, lines.at(-1) ?? 1], [0, 1]),
                    grid: !isTrend(),
                    axis: isTrend() ? false : { ticks: { values: lines, format: write, size: 0 } },
                },
            },
            ...(isTrend() ? { margin: { top: 4, right: 0, bottom: 2, left: 0 } } : {}),
            // write the whole period, each group with objects on a line
            focus: "group-x",
            tooltip: {
                use: tooltip,
                ...(isGrouped
                    ? {
                          content: (focused: readonly { readonly datum: ObjectChartPoint }[]) => ({
                              title: focused.some(({ datum }) => datum.value !== 0)
                                  ? (focused[0]?.datum.period ?? "")
                                  : `${focused[0]?.datum.period ?? ""} · ${write(0)}`,
                              rows: focused
                                  .filter(({ datum }) => datum.value !== 0)
                                  .map(({ datum }) => ({
                                      label: datum.group,
                                      value: write(datum.value),
                                      color: datum.fill,
                                  })),
                          }),
                      }
                    : {
                          formatGroup: (focused: readonly { readonly datum: ObjectChartPoint }[]) =>
                              focused
                                  .slice(0, 1)
                                  .map(({ datum }) => `${datum.period} · ${write(datum.value)}`)
                                  .join(""),
                      }),
            },
        });
    };

    return (
        <div ref={setElement} data-slot="object-chart" {...style.attrs(styles.time)}>
            <Chart
                label={properties.label}
                height={height()}
                definition={definition()}
                onSelect={(point) => {
                    const period = point?.datum.period;
                    const filled = properties.points.find(
                        (each) => each.period === period && !each.isEmpty,
                    );
                    properties.onSelect?.(filled);
                }}
                table={{
                    rows: properties.points,
                    columns: [
                        { key: "period", label: locale().render(t.context("label")`Period`) },
                        ...(isSplit()
                            ? [
                                  {
                                      key: "group" as const,
                                      label: locale().render(t.context("label")`Group`),
                                  },
                              ]
                            : []),
                        {
                            key: "value",
                            label: locale().render(t.context("label")`Value`),
                            format: (value) => written()(Number(value)),
                        },
                    ],
                }}
            />
        </div>
    );
}

/** Add up the values of each period, as the bars stack. */
function heightsOf(points: readonly ObjectChartPoint[]): readonly number[] {
    return [...Map.groupBy(points, ({ period }) => period).values()].map((stacked) =>
        stacked.reduce((sum, { value }) => sum + value, 0),
    );
}
