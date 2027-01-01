import { type ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, weight, width } from "@destack/theme/tokens.stylex";
import { createMemo, createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { createResizeObserver } from "@destack/view/primitives/resize-observer";
import { Chart, chartMark, defineChart } from "../chart/index.ts";
import { pie, polar, radialArc } from "../chart/module/polar.ts";
import { tooltip } from "../chart/module/tooltip.ts";
import { ObjectGroupTitle } from "../object-group/index.ts";
import { ObjectChartKey, ObjectChartPress, useGroupFills } from "./legend.tsx";
import { useChartSelection } from "./selection.ts";
import { type ObjectChartProperties, ObjectChartValue } from "./value.tsx";

/** The least width of a donut in pixels, with room for a number in the middle. */
const LEAST_SIZE = 112;
/** The most width of a donut in pixels, as high as six groups beside it. */
const MOST_SIZE = 176;
/** The share of a donut's radius that is the hole. */
const HOLE = 0.7;

/** The styles of a donut beside its groups. */
const styles = style.create({
    // set the donut beside the groups, and above them on a narrow page
    donut: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "center",
        columnGap: space[6],
        rowGap: space[3],
        flexGrow: 1,
        flexBasis: 0,
        minBlockSize: `${String(LEAST_SIZE)}px`,
    },
    figure: (size: number) => ({
        position: "relative",
        flexShrink: 0,
        inlineSize: `${String(size)}px`,
        blockSize: `${String(size)}px`,
    }),
    // leave the slices below to the pointer
    middle: {
        position: "absolute",
        inset: 0,
        display: "grid",
        placeItems: "center",
        pointerEvents: "none",
        fontWeight: weight.semibold,
        fontVariantNumeric: "tabular-nums",
    },
    // line up the titles, the values and the shares
    groups: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto auto",
        columnGap: space[3],
        rowGap: space[1],
        flexGrow: 1,
        flexBasis: `${String(LEAST_SIZE)}px`,
        maxInlineSize: width.popover,
        margin: 0,
    },
    group: {
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: "subgrid",
        alignItems: "center",
        position: "relative",
    },
    title: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    value: { margin: 0, textAlign: "end", fontVariantNumeric: "tabular-nums" },
    share: { color: color.mutedForeground },
});

/** Render each group of a layout as a slice of a ring, the total in the middle. */
export function ObjectChartDonut<Row extends ObjectRow>(
    properties: ObjectChartProperties<Row>,
): JSX.Element {
    // measure the room around the donut
    const [element, setElement] = createSignal<HTMLElement>();
    const [size, setSize] = createSignal(LEAST_SIZE, { ownedWrite: true });
    createResizeObserver(element, (rectangle) => {
        const fitting = Math.floor(Math.min(rectangle.width, rectangle.height));
        setSize(Math.min(MOST_SIZE, Math.max(LEAST_SIZE, fitting)));
    });

    // measure the groups with objects
    const locale = useLocale();
    const groups = () => properties.query.totals().groups;
    const fills = useGroupFills(properties.query, groups, "each");
    const slices = createMemo(() =>
        groups()
            .map((group) => ({
                key: group.key,
                group,
                fill: fills(group),
                value: properties.query.totals().measure(properties.display.total, group),
            }))
            .filter(({ value }) => value > 0),
    );
    const sum = () => slices().reduce((total, { value }) => total + value, 0);

    // draw a slice for each group
    const selection = useChartSelection(properties.query);
    const definition = () => {
        // write a slice's share
        const localization = locale();
        const all = sum();
        const drawn = slices();

        return defineChart({
            marks: [
                polar({
                    marks: [
                        radialArc(pie(drawn, { value: "value" }), {
                            innerRadius: ({ radius }) => radius * HOLE,
                            ...chartMark.arc,
                            color: "key",
                            key: "key",
                        }),
                    ],
                    scales: { angle: null, radius: null },
                }),
            ],
            color: {
                domain: drawn.map(({ key }) => key),
                range: drawn.map(({ fill }) => fill),
            },
            scales: { x: null, y: null },
            margin: 0,
            tooltip: {
                use: tooltip,
                format: ({ datum }) => localization.number(datum.value / all, { style: "percent" }),
            },
        });
    };

    return (
        <div ref={setElement} data-slot="object-chart" {...style.attrs(styles.donut)}>
            {/* The ring around the total */}
            <div {...style.attrs(styles.figure(size()))}>
                <Chart
                    label={locale().render(properties.query.layout().title)}
                    height={size()}
                    definition={definition()}
                    onSelect={(point) => {
                        // select the slice, and nothing beside the ring
                        const own =
                            point === null ? undefined : selection.ofGroup(point.datum.group);
                        if (own === undefined) {
                            properties.query.select(undefined);
                        } else {
                            selection.toggle(own);
                        }
                    }}
                />
                <span {...style.attrs(text.xl, styles.middle)}>
                    <ObjectChartValue {...properties} />
                </span>
            </div>

            {/* The groups, each with the value and the share */}
            <dl {...style.attrs(text.sm, styles.groups)}>
                <For each={slices()} keyed={({ key }) => key}>
                    {(slice) => (
                        <div {...style.attrs(styles.group)}>
                            <dt {...style.attrs(styles.title)}>
                                <ObjectChartPress query={properties.query} group={slice().group} />
                                <ObjectChartKey fill={slice().fill} />
                                <ObjectGroupTitle
                                    object={properties.query.catalog.type}
                                    layout={properties.query.layout()}
                                    group={slice().group}
                                />
                            </dt>
                            <dd {...style.attrs(styles.value)}>
                                <ObjectChartValue {...properties} group={slice().group} />
                            </dd>
                            <dd {...style.attrs(styles.value, styles.share)}>
                                <Show when={sum() > 0}>
                                    {locale().number(slice().value / sum(), { style: "percent" })}
                                </Show>
                            </dd>
                        </div>
                    )}
                </For>
            </dl>
        </div>
    );
}
