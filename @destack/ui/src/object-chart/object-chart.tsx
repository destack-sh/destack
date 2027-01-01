import { Layout, ObjectGroup, type ObjectRow } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, size, space, weight } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX, Match, Show, Switch } from "@destack/view";
import { ObjectGroupIcon, ObjectGroupTitle } from "../object-group/index.ts";
import { ObjectChartDonut } from "./donut.tsx";
import { ObjectChartLegend, ObjectChartPress, useGroupFills } from "./legend.tsx";
import { ObjectChartTime, ObjectChartTrend } from "./time.tsx";
import { type ObjectChartProperties, ObjectChartValue } from "./value.tsx";

/** The styles of a number, and of a bar for each group. */
const styles = style.create({
    // set the number over its trend
    figure: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minBlockSize: 0,
        gap: space[1],
    },
    number: {
        fontSize: `calc(${space[8]} + ${space[2]})`,
        lineHeight: 1,
        fontWeight: weight.semibold,
        letterSpacing: "-0.03em",
        fontVariantNumeric: "tabular-nums",
    },
    // line up the titles, the bars and the values of all groups
    groups: {
        display: "grid",
        gridTemplateColumns: "fit-content(40%) minmax(0, 1fr) auto",
        alignItems: "center",
        columnGap: space[3],
        margin: 0,
    },
    group: {
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: "subgrid",
        alignItems: "center",
        minBlockSize: size.row,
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
    // show the length of the longest bar behind each, the lengths a hair apart
    track: {
        display: "flex",
        gap: "1px",
        blockSize: space[2],
        borderRadius: radius.full,
        backgroundColor: color.muted,
        overflow: "hidden",
    },
    bar: (share: number, fill: string) => ({
        inlineSize: `${String(share * 100)}%`,
        backgroundColor: fill,
    }),
    value: {
        margin: 0,
        textAlign: "end",
        fontWeight: weight.medium,
        fontVariantNumeric: "tabular-nums",
    },
});

/** Render the number of a layout's objects or a total, for each group or over time. */
export function ObjectChart<Row extends ObjectRow>(
    properties: ObjectChartProperties<Row>,
): JSX.Element {
    // draw one number without groups
    const layout = () => properties.query.layout();
    const isGrouped = () => properties.display.form !== "number";

    return (
        <Switch
            fallback={
                <div {...style.attrs(styles.figure)}>
                    <span data-slot="object-chart-number" {...style.attrs(styles.number)}>
                        <ObjectChartValue {...properties} />
                    </span>
                    <Show when={properties.display.total === undefined}>
                        <ObjectChartTrend {...properties} />
                    </Show>
                </div>
            }
        >
            <Match when={isGrouped() && Layout.period(layout())}>
                {(grouping) => (
                    <ObjectChartTime {...properties} field={grouping().field} by={grouping().by} />
                )}
            </Match>
            <Match when={properties.display.form === "donut"}>
                <ObjectChartDonut {...properties} />
            </Match>
            <Match when={isGrouped() && Layout.values(layout()).length > 0}>
                <ObjectChartGroups {...properties} />
            </Match>
        </Switch>
    );
}

/** Render a bar for each group of a layout, split by the next field. */
function ObjectChartGroups<Row extends ObjectRow>(
    properties: ObjectChartProperties<Row>,
): JSX.Element {
    // measure the bars against the longest
    const groups = () => properties.query.totals().groups;
    const valueOf = (group: ObjectGroup<JsonObject>) =>
        properties.query.totals().measure(properties.display.total, group);
    const most = createMemo(() => Math.max(1, ...groups().map(valueOf)));
    const object = () => properties.query.catalog.type;
    const layout = () => properties.query.layout();

    // color a bar as the value, or each length as the value inside
    const lanes = () => ObjectGroup.lanes(groups());
    const fills = useGroupFills(properties.query, groups, "one");
    const laneFills = useGroupFills(properties.query, lanes, "each");
    const lengths = (group: ObjectGroup<JsonObject>) =>
        group.groups.length === 0
            ? [{ key: group.key, share: valueOf(group) / most(), fill: fills(group) }]
            : group.groups.map((inner) => ({
                  key: inner.key,
                  share: valueOf(inner) / most(),
                  fill: laneFills(inner),
              }));

    return (
        <>
            <ObjectChartLegend query={properties.query} groups={lanes()} />
            <dl data-slot="object-chart" {...style.attrs(text.sm, styles.groups)}>
                <For each={groups()} keyed={(group) => group.key}>
                    {(group) => (
                        <div {...style.attrs(styles.group)}>
                            <dt {...style.attrs(styles.title)}>
                                <ObjectGroupIcon
                                    object={object()}
                                    layout={layout()}
                                    group={group()}
                                />
                                <ObjectGroupTitle
                                    object={object()}
                                    layout={layout()}
                                    group={group()}
                                />
                                <ObjectChartPress query={properties.query} group={group()} />
                            </dt>
                            <span aria-hidden="true" {...style.attrs(styles.track)}>
                                <For each={lengths(group())} keyed={({ key }) => key}>
                                    {(length) => (
                                        <span
                                            {...style.attrs(
                                                styles.bar(length().share, length().fill),
                                            )}
                                        />
                                    )}
                                </For>
                            </span>
                            <dd {...style.attrs(styles.value)}>
                                <ObjectChartValue {...properties} group={group()} />
                            </dd>
                        </div>
                    )}
                </For>
            </dl>
        </>
    );
}
