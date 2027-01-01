import { Choice, type ObjectGroup, type ObjectRow } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    For,
    type JSX,
    type LayoutQuery,
    Show,
    useActionContext,
    useLocale,
} from "@destack/view";
import { CHART_PALETTE } from "../chart/index.ts";
import { ObjectGroupTitle } from "../object-group/index.ts";
import { fade, useChartSelection } from "./selection.ts";

/** The styles of the groups that split a chart. */
const styles = style.create({
    // name the groups that split a chart
    legend: {
        display: "flex",
        flexWrap: "wrap",
        columnGap: space[4],
        rowGap: space[1],
        margin: 0,
        marginBlockEnd: space[2],
        padding: 0,
        listStyle: "none",
        color: color.mutedForeground,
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
    // let the press reach over the edges of an entry
    entry: { position: "relative", overflow: "visible" },
    key: (fill: string) => ({
        flexShrink: 0,
        inlineSize: space[2],
        blockSize: space[2],
        borderRadius: radius.full,
        backgroundColor: fill,
    }),
    // cover a row, a little wider than the text
    press: {
        appearance: "none",
        position: "absolute",
        insetBlock: 0,
        insetInline: `calc(-1 * ${space[2]})`,
        borderStyle: "none",
        borderRadius: radius[2],
        cursor: "default",
    },
});

/** Render the press that lists the objects of a group alone, nothing without a list. */
export function ObjectChartPress<Row extends ObjectRow>(properties: {
    /** The objects. */
    readonly query: LayoutQuery<Row>;
    /** The group. */
    readonly group: ObjectGroup<JsonObject>;
}): JSX.Element {
    // select the group's objects
    const selection = useChartSelection(properties.query);
    const selected = () => selection.ofGroup(properties.group);

    return (
        <Show when={selected()}>
            {(own) => (
                <button
                    type="button"
                    aria-label={own().title}
                    aria-pressed={selection.isSelected(own()) ? "true" : "false"}
                    onClick={() => selection.toggle(own())}
                    {...style.attrs(styles.press, state.hover, state.focus)}
                />
            )}
        </Show>
    );
}

/** Render the color of a group beside the title. */
export function ObjectChartKey(properties: {
    /** The color. */
    readonly fill: string;
}): JSX.Element {
    return <span aria-hidden="true" {...style.attrs(styles.key(properties.fill))} />;
}

/** Render the groups that split a chart, each beside a color, nothing without any. */
export function ObjectChartLegend<Row extends ObjectRow>(properties: {
    /** The objects. */
    readonly query: LayoutQuery<Row>;
    /** The groups. */
    readonly groups: readonly ObjectGroup<JsonObject>[];
}): JSX.Element {
    const fills = useGroupFills(properties.query, () => properties.groups, "each");

    return (
        <Show when={properties.groups.length > 0}>
            <ul data-slot="object-chart-legend" {...style.attrs(text.sm, styles.legend)}>
                <For each={properties.groups} keyed={(group) => JSON.stringify(group.value)}>
                    {(group) => (
                        <li {...style.attrs(styles.title, styles.entry)}>
                            <ObjectChartPress query={properties.query} group={group()} />
                            <ObjectChartKey fill={fills(group())} />
                            <ObjectGroupTitle
                                object={properties.query.catalog.type}
                                layout={properties.query.layout()}
                                group={group()}
                            />
                        </li>
                    )}
                </For>
            </ul>
        </Show>
    );
}

/** Follow the color of each group, faint beside a selected one: the value's, else a series. */
export function useGroupFills<Row extends ObjectRow, Item extends JsonObject>(
    query: LayoutQuery<Row>,
    groups: Accessor<readonly ObjectGroup<Item>[]>,
    series: "one" | "each",
): (group: ObjectGroup<Item>) => string {
    // read the color of each value
    const locale = useLocale();
    const context = useActionContext();
    const fills = createMemo(() => {
        // find the colors of the values
        const colors = groups().map(
            (group) =>
                Choice.group(query.catalog.type, query.layout(), group, context(), locale()).color,
        );
        const isColored = colors.some((hue) => hue !== undefined) || hasColors(query, groups()[0]);

        // color the others by series, or plainly beside colored ones
        return new Map(
            groups().map((group, index) => {
                // choose the color beside those of the others
                const hue = colors[index];
                const own = series === "one" ? CHART_PALETTE[0] : CHART_PALETTE[index];
                const plain = isColored ? color.foreground : (own ?? color.mutedForeground);

                return [
                    JSON.stringify(group.value),
                    hue === undefined ? plain : swatches[hue].mark,
                ];
            }),
        );
    });

    // fade the groups beside a selected one
    const selection = useChartSelection(query);

    return (group) => {
        const fill = fills().get(JSON.stringify(group.value)) ?? CHART_PALETTE[0];

        return selection.isBeside(selection.ofGroup(group)) ? fade(fill) : fill;
    };
}

/** Report whether the field of a group has a choice with a color, shown or not. */
function hasColors<Row extends ObjectRow>(
    query: LayoutQuery<Row>,
    group: ObjectGroup<JsonObject> | undefined,
): boolean {
    const field = query.catalog.type.field(group?.field ?? "", query.catalog.properties());

    return field?.choices?.some((choice) => choice.color !== undefined) === true;
}
