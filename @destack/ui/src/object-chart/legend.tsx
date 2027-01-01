import { Choice, type ObjectGroup, type ObjectRow } from "@destack/object";
import { canonicalize, type JsonObject } from "@destack/schema";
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
    useContext,
    useLocale,
} from "@destack/view";
import { CHART_PALETTE } from "../chart/index.ts";
import { ObjectFilterContext } from "../object-filter/state.ts";
import { ObjectGroupTitle } from "../object-group/index.ts";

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

/** Read and change whether the filter around shows the objects of a group alone. */
export function useGroupChoice() {
    // find the value in the filter
    const filter = useContext(ObjectFilterContext);
    const isSelectable = ({ field }: ObjectGroup<JsonObject>) =>
        field !== null && filter?.isSelectable(field, "value") === true;

    return {
        /** Report whether the filter can choose the group. */
        isSelectable,
        /** Report whether the filter has the group. */
        isSelected: ({ field, value }: ObjectGroup<JsonObject>) =>
            filter
                ?.choice(field ?? "")
                ?.values.some((each) => canonicalize(each) === canonicalize(value ?? null)) ===
            true,
        /** Add the group to the filter, or remove it. */
        toggle: (group: ObjectGroup<JsonObject>) => {
            if (group.field !== null && isSelectable(group)) {
                filter?.toggleValue(group.field, group.value ?? null);
            }
        },
    };
}

/** Render the press that shows the objects of a group alone, nothing without a filter. */
export function ObjectChartPress<Row extends ObjectRow>(properties: {
    /** The objects. */
    readonly query: LayoutQuery<Row>;
    /** The group. */
    readonly group: ObjectGroup<JsonObject>;
}): JSX.Element {
    // filter by the group's value
    const choice = useGroupChoice();

    // say the group's title
    const locale = useLocale();
    const context = useActionContext();
    const title = () => {
        const { query, group } = properties;

        return Choice.group(query.catalog.type, query.layout(), group, context(), locale()).title;
    };

    return (
        <Show when={choice.isSelectable(properties.group)}>
            <button
                type="button"
                aria-label={title()}
                aria-pressed={choice.isSelected(properties.group) ? "true" : "false"}
                onClick={() => choice.toggle(properties.group)}
                {...style.attrs(styles.press, state.hover, state.focus)}
            />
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

/** Follow the color of each group: the value's color, else one series for all or for each. */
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

    return (group) => fills().get(JSON.stringify(group.value)) ?? CHART_PALETTE[0];
}

/** Report whether the field of a group has a choice with a color, shown or not. */
function hasColors<Row extends ObjectRow>(
    query: LayoutQuery<Row>,
    group: ObjectGroup<JsonObject> | undefined,
): boolean {
    const field = query.catalog.type.field(group?.field ?? "", query.catalog.properties());

    return field?.choices?.some((choice) => choice.color !== undefined) === true;
}
