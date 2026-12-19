import * as style from "@destack/style";
import { defineScenario } from "@destack/scenario";
import * as typography from "@destack/theme/text";
import { color, space, weight, width } from "@destack/theme/tokens.stylex";
import { Badge } from "../badge/index.ts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../card/index.ts";
import { Chart } from "./chart.tsx";
import {
    areaY,
    barX,
    barY,
    chartAxis,
    ChartFigure,
    ChartLegend,
    ChartLegendItem,
    ChartLegendKey,
    ChartLegendLabel,
    ChartLegendValue,
    chartMark,
    defineChart,
    dot,
    group,
    lineY,
    text,
} from "./index.ts";
import { pie, polar, radialArc } from "./module/polar.ts";
import { For, type JSX } from "@destack/view";
import { scaleBand } from "./module/scales/band.ts";
import { scaleLinear } from "./module/scales/linear.ts";
import { scalePoint } from "./module/scales/point.ts";
import { tooltip } from "./module/tooltip.ts";
import { viewInteraction } from "@destack/view/scenario";

/** The notes written each month in two notebooks. */
const WRITTEN = [
    { month: "Jan", notebook: "Work", notes: 18 },
    { month: "Feb", notebook: "Work", notes: 24 },
    { month: "Mar", notebook: "Work", notes: 21 },
    { month: "Apr", notebook: "Work", notes: 30 },
    { month: "Jan", notebook: "Trips", notes: 6 },
    { month: "Feb", notebook: "Trips", notes: 4 },
    { month: "Mar", notebook: "Trips", notes: 11 },
    { month: "Apr", notebook: "Trips", notes: 15 },
] as const;

/** The notes in each notebook. */
const NOTEBOOKS = [
    { notebook: "Work", notes: 93 },
    { notebook: "Trips", notes: 36 },
    { notebook: "Recipes", notes: 22 },
    { notebook: "Reading", notes: 14 },
] as const;

/** The length and the edits of each note. */
const NOTES = [
    { title: "Plan", words: 120, edits: 4 },
    { title: "Lisbon", words: 860, edits: 12 },
    { title: "Pasta", words: 310, edits: 3 },
    { title: "Budget", words: 540, edits: 19 },
    { title: "Reading list", words: 220, edits: 8 },
] as const;

/** The two notebooks of the monthly notes, in the order they take the palette's colors. */
const TWO = ["Work", "Trips"] as const;

/** All four notebooks, in the order they take the palette's colors. */
const FOUR = ["Work", "Trips", "Recipes", "Reading"] as const;

/** The notes written each month in the work notebook. */
const WORK = WRITTEN.filter((row) => row.notebook === "Work");

/** The last month of each notebook, where its line ends in a dot. */
const LATEST = WRITTEN.filter((row) => row.month === "Apr");

/** A tooltip naming each notebook's notes in a month. */
const MONTH_TOOLTIP = {
    use: tooltip,
    items: [
        { channel: "x", label: "Month" },
        { channel: "y", label: "Notes" },
    ],
} as const;

/** The months on the horizontal axis, spaced evenly. */
const MONTHS = { scale: () => scalePoint().padding(0.4) };

/** A line per notebook of the notes written each month, with a tooltip and a legend. */
export const chartLine = defineScenario({
    of: Chart,
    name: "line",
    layout: "padded",
    render: () => (
        <Notebooks series={TWO}>
            <Chart
                label="Notes written each month by notebook"
                definition={defineChart({
                    marks: [
                        lineY(WRITTEN, { x: "month", y: "notes", z: "notebook" }),
                        dot(LATEST, { x: "month", y: "notes", color: "notebook", r: 4 }),
                    ],
                    scales: {
                        x: MONTHS,
                        y: { scale: scaleLinear, nice: true, grid: true },
                    },
                    tooltip: MONTH_TOOLTIP,
                })}
                table={{
                    rows: WRITTEN,
                    columns: [
                        { key: "month", label: "Month" },
                        { key: "notebook", label: "Notebook" },
                        { key: "notes", label: "Notes" },
                    ],
                }}
            />
        </Notebooks>
    ),
});

/** The notes written each month in the work notebook as a filled area. */
export const chartArea = defineScenario({
    of: Chart,
    name: "area",
    layout: "padded",
    render: () => (
        <Chart
            label="Notes written each month in Work"
            height={240}
            definition={defineChart({
                marks: [
                    areaY(WORK, { x: "month", y: "notes", ...chartMark.area }),
                    lineY(WORK, { x: "month", y: "notes" }),
                ],
                scales: {
                    x: MONTHS,
                    y: { scale: scaleLinear, nice: true, grid: true },
                },
                tooltip,
            })}
        />
    ),
});

/** The notes written each month by notebook in a compact chart, its legend with totals. */
export const chartCompact = defineScenario({
    of: Chart,
    name: "compact",
    layout: "padded",
    render: () => (
        <ChartFigure series={TWO} xstyle={compact.figure}>
            {/* Totals, keyed as the lines */}
            <ChartLegend>
                <ChartLegendItem series="Work">
                    <ChartLegendKey />
                    <ChartLegendLabel>Work</ChartLegendLabel>
                    <ChartLegendValue>93</ChartLegendValue>
                </ChartLegendItem>
                <ChartLegendItem series="Trips">
                    <ChartLegendKey />
                    <ChartLegendLabel>Trips</ChartLegendLabel>
                    <ChartLegendValue>36</ChartLegendValue>
                </ChartLegendItem>
            </ChartLegend>

            {/* Notes by month, labelled at its ends */}
            <Chart
                label="Notes written each month by notebook"
                height={120}
                definition={defineChart({
                    marks: [
                        lineY(WRITTEN, {
                            x: "month",
                            y: "notes",
                            z: "notebook",
                            color: "notebook",
                        }),
                    ],
                    scales: {
                        x: {
                            scale: () => scalePoint(),
                            axis: chartAxis.ends(["Jan", "Apr"]),
                        },
                        y: { scale: scaleLinear, nice: true, grid: true, axis: false },
                    },
                    margin: { left: 0, right: 0 },
                    tooltip: MONTH_TOOLTIP,
                })}
            />
        </ChartFigure>
    ),
});

/** A bar per notebook of the notes in it. */
export const chartBar = defineScenario({
    of: Chart,
    name: "bar",
    layout: "padded",
    render: (properties) => (
        <Chart
            {...properties}
            xstyle={card.wide}
            label="Notes per notebook"
            definition={defineChart({
                marks: [
                    barY(NOTEBOOKS, {
                        x: "notebook",
                        y: "notes",
                        ...chartMark.bar,
                    }),
                ],
                scales: {
                    x: { scale: () => scaleBand().padding(0.4), axis: { label: "Notebook" } },
                    y: { scale: scaleLinear, nice: true, grid: true, axis: { label: "Notes" } },
                },
                tooltip,
            })}
        />
    ),
    when: [
        {
            set: {
                height: 240,
            },
        },
    ],
});

/** A dot per note of its length against its edits. */
export const chartScatter = defineScenario({
    of: Chart,
    name: "scatter",
    layout: "padded",
    render: () => (
        <Chart
            label="Length and edits of each note"
            description="Words on the horizontal axis, edits on the vertical axis."
            definition={defineChart({
                marks: [dot(NOTES, { x: "words", y: "edits" })],
                scales: {
                    x: { scale: scaleLinear, nice: true, axis: { label: "Words" } },
                    y: { scale: scaleLinear, nice: true, grid: true, axis: { label: "Edits" } },
                },
                tooltip,
            })}
        />
    ),
});

/** A donut of the share of notes in each notebook. */
export const chartPie = defineScenario({
    of: Chart,
    name: "pie",
    layout: "padded",
    render: () => (
        <Notebooks series={FOUR}>
            <Chart
                label="Share of notes per notebook"
                height={240}
                definition={defineChart({
                    marks: [
                        polar({
                            inset: 8,
                            marks: [
                                radialArc(pie(NOTEBOOKS, { value: "notes" }), {
                                    innerRadius: ({ radius }) => radius * 0.6,
                                    ...chartMark.arc,
                                    color: "notebook",
                                    key: "notebook",
                                }),
                            ],
                            scales: { angle: null, radius: null },
                        }),
                    ],
                    scales: { x: null, y: null },
                    tooltip,
                })}
                table={{
                    rows: NOTEBOOKS,
                    columns: [
                        { key: "notebook", label: "Notebook" },
                        { key: "notes", label: "Notes" },
                    ],
                }}
            />
        </Notebooks>
    ),
});

/** The styles of the compact chart: an inspector's width, its stats above its plot. */
const compact = style.create({
    figure: {
        width: "20rem",
    },
});

/** The styles of the chart card: its width and its headline figure. */
const card = style.create({
    wide: {
        maxWidth: "40rem",
    },
    donut: {
        position: "relative",
        width: "20rem",
    },
    middle: {
        position: "absolute",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
    },
    card: {
        width: `calc(1.5 * ${width.popover})`,
    },
    figure: {
        display: "flex",
        alignItems: "baseline",
        gap: space[2],
        fontWeight: weight.semibold,
        fontVariantNumeric: "tabular-nums",
    },
    caption: {
        color: color.mutedForeground,
    },
});

/** A card of the notes written this month: the figure, its change and the months before it. */
export const chartCard = defineScenario({
    of: Chart,
    name: "card",
    render: () => (
        <Card xstyle={card.card}>
            <CardHeader>
                <CardDescription>Notes written in Work</CardDescription>
                <CardTitle>
                    <span {...style.attrs(typography.text["2xl"], card.figure)}>
                        30
                        <Badge variant="soft" color="gray">
                            +43%
                        </Badge>
                    </span>
                </CardTitle>
            </CardHeader>
            <CardContent>
                <Chart
                    label="Notes written each month in Work"
                    height={120}
                    definition={defineChart({
                        marks: [
                            areaY(WORK, { x: "month", y: "notes", ...chartMark.area }),
                            lineY(WORK, { x: "month", y: "notes" }),
                            dot(LATEST.slice(0, 1), { x: "month", y: "notes", r: 4 }),
                        ],
                        scales: {
                            x: { scale: () => scalePoint().padding(0) },
                            y: { scale: scaleLinear, nice: true },
                        },
                        guides: false,
                        tooltip,
                    })}
                />
                <p {...style.attrs(typography.text.xs, card.caption)}>Up from 21 in March</p>
            </CardContent>
        </Card>
    ),
});

/** The notes written each month, stacked by notebook, with a legend. */
export const chartStackedBar = defineScenario({
    of: Chart,
    name: "stackedBar",
    layout: "padded",
    render: () => (
        <Notebooks series={TWO}>
            <Chart
                label="Notes written each month by notebook"
                height={240}
                xstyle={card.wide}
                definition={defineChart({
                    marks: [
                        barY(WRITTEN, {
                            x: "month",
                            y: "notes",
                            color: "notebook",
                            ...chartMark.stackedBar,
                        }),
                    ],
                    scales: {
                        x: { scale: () => scaleBand().padding(0.4) },
                        y: { scale: scaleLinear, nice: true, grid: true },
                    },
                    tooltip: MONTH_TOOLTIP,
                })}
            />
        </Notebooks>
    ),
});

/** The notes across every notebook, which the donut's middle reads out. */
const TOTAL = NOTEBOOKS.reduce((sum, notebook) => sum + notebook.notes, 0);

/** A donut of the share of each notebook, its total of notes in the middle. */
export const chartDonutTotal = defineScenario({
    of: Chart,
    name: "donutTotal",
    render: () => (
        <div {...style.attrs(card.donut)}>
            <Chart
                label="Share of notes per notebook"
                description={`${String(TOTAL)} notes in all`}
                height={240}
                definition={defineChart({
                    marks: [
                        polar({
                            inset: 8,
                            marks: [
                                radialArc(pie(NOTEBOOKS, { value: "notes" }), {
                                    innerRadius: ({ radius }) => radius * 0.7,
                                    ...chartMark.arc,
                                    color: "notebook",
                                    key: "notebook",
                                }),
                            ],
                            scales: { angle: null, radius: null },
                        }),
                    ],
                    scales: { x: null, y: null },
                    tooltip,
                })}
            />
            <div aria-hidden="true" {...style.attrs(card.middle)}>
                <span {...style.attrs(typography.text["2xl"], card.figure)}>{TOTAL}</span>
                <span {...style.attrs(typography.text.xs, card.caption)}>notes</span>
            </div>
        </div>
    ),
});

/** The notes written each month in four notebooks over half a year. */
const MONTHLY = [
    ["Jan", 18, 6, 4, 2],
    ["Feb", 24, 4, 7, 3],
    ["Mar", 21, 11, 5, 6],
    ["Apr", 30, 15, 6, 4],
    ["May", 27, 9, 9, 8],
    ["Jun", 33, 12, 7, 11],
].flatMap(([month, ...counts]) =>
    ["Work", "Trips", "Recipes", "Reading"].map((notebook, index) => ({
        month: String(month),
        notebook,
        notes: Number(counts[index]),
    })),
);

/** The least gap between two end labels in notes, about a label's height on the plot. */
const LABEL_GAP = 4;

/** The last month of each of the four notebooks, each label moved up clear of the one below. */
const MONTHLY_LATEST = MONTHLY.filter((row) => row.month === "Jun")
    .toSorted((first, second) => first.notes - second.notes)
    .map((row, index, rows) => {
        // place the label at its value, else a gap above each label below
        const floors = rows
            .slice(0, index + 1)
            .map((each, step) => each.notes + (index - step) * LABEL_GAP);
        const at = Math.max(...floors);

        return { ...row, at };
    });

/** A line per notebook over half a year, each ending in a dot with its count. */
export const chartLines = defineScenario({
    of: Chart,
    name: "lines",
    layout: "padded",
    render: () => (
        <Notebooks series={FOUR}>
            <Chart
                label="Notes written each month in four notebooks"
                height={260}
                definition={defineChart({
                    marks: [
                        lineY(MONTHLY, { x: "month", y: "notes", z: "notebook" }),
                        dot(MONTHLY_LATEST, { x: "month", y: "notes", color: "notebook", r: 4 }),
                        text(MONTHLY_LATEST, {
                            x: "month",
                            y: "at",
                            text: "notes",
                            anchor: "start",
                            dx: 10,
                        }),
                    ],
                    scales: {
                        x: MONTHS,
                        y: { scale: scaleLinear, nice: true, grid: true },
                    },
                    tooltip: MONTH_TOOLTIP,
                })}
            />
        </Notebooks>
    ),
});

/** Bars side by side per month, one per notebook. */
export const chartGroupedBar = defineScenario({
    of: Chart,
    name: "groupedBar",
    layout: "padded",
    render: () => (
        <Notebooks series={TWO}>
            <Chart
                label="Notes written each month by notebook, side by side"
                height={240}
                xstyle={card.wide}
                definition={defineChart({
                    marks: [
                        barY(WRITTEN, {
                            x: "month",
                            y: "notes",
                            color: "notebook",
                            layout: group(),
                            ...chartMark.bar,
                        }),
                    ],
                    scales: {
                        x: { scale: () => scaleBand().padding(0.3) },
                        y: { scale: scaleLinear, nice: true, grid: true },
                    },
                    tooltip: MONTH_TOOLTIP,
                })}
            />
        </Notebooks>
    ),
});

/** The notebooks ranked by their notes, each bar labelled with its count. */
export const chartRanking = defineScenario({
    of: Chart,
    name: "ranking",
    layout: "padded",
    render: () => (
        <Chart
            label="Notebooks ranked by notes"
            height={180}
            xstyle={card.wide}
            definition={defineChart({
                marks: [
                    barX(NOTEBOOKS, {
                        x: "notes",
                        y: "notebook",
                        ...chartMark.bar,
                    }),
                    text(NOTEBOOKS, {
                        x: "notes",
                        y: "notebook",
                        text: "notes",
                        anchor: "start",
                        dx: 8,
                    }),
                ],
                scales: {
                    x: { scale: scaleLinear, nice: true, axis: false },
                    y: { scale: () => scaleBand().padding(0.3) },
                },
                tooltip,
            })}
        />
    ),
});

/** The days of a two-week cycle: its scope, the work done and the even pace to finish. */
const CYCLE = [0, 1, 3, 3, 5, 8, 9, 11, 11, 13, 16, 18, 19, 21].map((done, day) => ({
    day: day + 1,
    scope: day < 5 ? 20 : day < 9 ? 24 : 26,
    done,
    pace: Math.round(((day + 1) / 14) * 26),
}));

/** A cycle's burn-up: scope and done rising over its days, the even pace dashed. */
export const chartBurnUp = defineScenario({
    of: Chart,
    name: "burnUp",
    layout: "padded",
    render: () => (
        <Chart
            label="Cycle progress: scope and done tasks by day"
            height={240}
            xstyle={card.wide}
            definition={defineChart({
                marks: [
                    lineY(CYCLE, {
                        x: "day",
                        y: "pace",
                        strokeWidth: 1.5,
                        strokeDasharray: "6 4",
                        stroke: color.mutedForeground,
                    }),
                    lineY(CYCLE, {
                        x: "day",
                        y: "scope",
                        stroke: color.foreground,
                    }),
                    areaY(CYCLE, { x: "day", y: "done", ...chartMark.area }),
                    lineY(CYCLE, { x: "day", y: "done" }),
                ],
                scales: {
                    x: { scale: scaleLinear },
                    y: { scale: scaleLinear, nice: true, grid: true },
                },
                tooltip,
            })}
        />
    ),
});

/** Focus a chart's first point and move between its points with the arrow keys, each announced. */
export const chartMoveBetweenPoints = defineScenario({
    of: Chart,
    interaction: viewInteraction,
    name: "moveBetweenPoints",
    from: chartBar,
    parameters: {},
    when: [
        {
            focus: { role: "img", name: "Notes per notebook" },
            then: [{ name: { role: "status" }, is: "Notebook: Work\nNotes: 93" }],
        },
        {
            press: "ArrowRight",
            then: [{ name: { role: "status" }, is: "Notebook: Trips\nNotes: 36" }],
        },
        {
            press: "ArrowLeft",
            then: [{ name: { role: "status" }, is: "Notebook: Work\nNotes: 93" }],
        },
    ],
});

/** Point at the lines in March, which draws the crosshair and the month's tooltip. */
export const chartPointAtLines = defineScenario({
    of: Chart,
    interaction: viewInteraction,
    name: "pointAtLines",
    from: chartLines,
    parameters: {},
    when: [
        {
            pointerMove: { role: "img", name: "Notes written each month in four notebooks" },
            position: { x: 420, y: 120 },
        },
    ],
});

/** Point at a stacked bar, which brings out its month and its tooltip. */
export const chartPointAtStackedBar = defineScenario({
    of: Chart,
    interaction: viewInteraction,
    name: "pointAtStackedBar",
    from: chartStackedBar,
    parameters: {},
    when: [
        {
            pointerMove: { role: "img", name: "Notes written each month by notebook" },
            position: { x: 420, y: 160 },
        },
    ],
});

/** Ten thousand response times, one a second, a deterministic ripple over a slow rise. */
const READINGS = Array.from({ length: 10_000 }, (_, at) => ({
    at,
    milliseconds: 120 + at / 100 + 40 * Math.sin(at / 37) * Math.cos(at / 11),
}));

/** Ten thousand readings drawn as dots on a canvas, as large datasets draw. */
export const chartCanvas = defineScenario({
    of: Chart,
    name: "canvas",
    layout: "padded",
    render: () => (
        <Chart
            label="Ten thousand response times"
            renderer="canvas"
            definition={defineChart({
                marks: [dot(READINGS, { x: "at", y: "milliseconds" })],
                scales: {
                    x: { scale: scaleLinear },
                    y: { scale: scaleLinear, nice: true, grid: true },
                },
            })}
        />
    ),
});

/** Render a chart of notebooks with their legend above it. */
function Notebooks(properties: {
    /** The notebooks, in the order they take the palette's colors. */
    readonly series: readonly string[];
    /** The chart. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <ChartFigure series={properties.series}>
            {/* Legend */}
            <ChartLegend>
                <For each={properties.series}>
                    {(notebook) => (
                        <ChartLegendItem series={notebook}>
                            <ChartLegendKey />
                            <ChartLegendLabel>{notebook}</ChartLegendLabel>
                        </ChartLegendItem>
                    )}
                </For>
            </ChartLegend>

            {/* Chart */}
            {properties.children}
        </ChartFigure>
    );
}
