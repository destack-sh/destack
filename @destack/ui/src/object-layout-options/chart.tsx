import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { Layout, type ObjectChartDisplay, ObjectChartForm } from "@destack/object";
import * as style from "@destack/style";
import { color, radius, size } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { Switch } from "../switch/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { ObjectLayoutOptionsRow, ObjectLayoutOptionsSelect } from "./row.tsx";
import { NONE, useGrouping, useOptions } from "./state.ts";

/** The styles of a chart's options. */
const styles = style.create({
    // fill the width of the choices below
    forms: {
        display: "grid",
        gridAutoFlow: "column",
        gridAutoColumns: "minmax(0, 1fr)",
        gap: 0,
        inlineSize: "50%",
        flexShrink: 0,
        borderRadius: radius[4],
        // see-through, so that the choices read on a popover and a panel
        backgroundColor: `color-mix(in oklab, ${color.foreground} 6%, transparent)`,
    },
    form: {
        height: size[1],
        minWidth: 0,
        borderRadius: radius[4],
        backgroundColor: { default: "transparent", ":is([data-pressed])": color.card },
        color: { default: color.mutedForeground, ":is([data-pressed])": color.foreground },
    },
});

/** The title of each form of a chart. */
const CHART_FORMS: Readonly<Record<ObjectChartForm, Message>> = {
    number: t.context("option")`Number`,
    bar: t.context("option")`Bars`,
    line: t.context("option")`Line`,
    area: t.context("option")`Area`,
    donut: t.context("option")`Donut`,
};

/** The icon of each form of a chart. */
const CHART_ICONS: Readonly<Record<ObjectChartForm, IconName>> = {
    number: "hash",
    bar: "chart-column",
    line: "chart-line",
    area: "chart-area",
    donut: "chart-donut",
};

/** Render the choices of a chart alone: the form, the measure and the running total. */
export function ObjectLayoutOptionsChart(): JSX.Element {
    // read the chart, and the totals of the type's layouts
    const locale = useLocale();
    const options = useOptions();
    const grouping = useGrouping();
    const current = () => {
        const { display } = options.layout;

        return display.kind === "chart" ? display : undefined;
    };
    const totals = (): NonNullable<Layout["totals"]> =>
        Object.fromEntries(
            [...options.object.layouts, options.layout].flatMap((layout) =>
                Object.entries(layout.totals ?? {}),
            ),
        );
    const totalTitle = (name: string) => {
        const measure = totals()[name];
        const label =
            measure === undefined || !("column" in measure)
                ? undefined
                : options.object.label(measure.column);

        return label === undefined ? name : locale().capitalize(locale().render(label));
    };
    const isAddable = (name: string) => name === NONE || totals()[name]?.function === "sum";
    const change = (chart: ObjectChartDisplay) =>
        options.arrange({
            display: chart,
            ...(chart.total === undefined ? {} : { totals: totals() }),
            ...grouping.fitting(chart.form),
        });

    // measure only what adds up to a whole in a donut
    const isMeasurable = (name: string, form: ObjectChartForm) =>
        form !== "donut" || isAddable(name);
    const draw = (chart: ObjectChartDisplay, form: ObjectChartForm) => {
        const { total, ...rest } = chart;

        return change({
            ...rest,
            form,
            ...(total !== undefined && isMeasurable(total, form) ? { total } : {}),
        });
    };

    return (
        <Show when={current()}>
            {(chart) => (
                <>
                    {/* Form */}
                    <ObjectLayoutOptionsRow
                        icon="shapes"
                        title={locale().render(t.context("label")`Style`)}
                    >
                        <ToggleGroup
                            size="sm"
                            aria-label={locale().render(t.context("label")`Style`)}
                            value={chart().form}
                            disallowEmptySelection
                            onValueChange={(form) => draw(chart(), ObjectChartForm.parse(form))}
                            xstyle={styles.forms}
                        >
                            <For each={ObjectChartForm.options.filter(grouping.isDrawable)}>
                                {(form) => (
                                    <ToggleGroupItem
                                        value={form}
                                        aria-label={locale().render(CHART_FORMS[form])}
                                        xstyle={styles.form}
                                    >
                                        <Icon icon={CHART_ICONS[form]} />
                                    </ToggleGroupItem>
                                )}
                            </For>
                        </ToggleGroup>
                    </ObjectLayoutOptionsRow>

                    {/* Value */}
                    <ObjectLayoutOptionsSelect
                        icon="sigma"
                        title={locale().render(t.context("label")`Value`)}
                        value={chart().total ?? NONE}
                        choices={[
                            {
                                value: NONE,
                                title: locale().capitalize(
                                    locale().render(options.object.declared.title, { count: 2 }),
                                ),
                            },
                            ...Object.keys(totals())
                                .filter((name) => isMeasurable(name, chart().form))
                                .map((name) => ({ value: name, title: totalTitle(name) })),
                        ]}
                        onValueChange={(total) => {
                            const { total: _total, isCumulative, ...rest } = chart();
                            const isAdded = isCumulative === true && isAddable(total);
                            change({
                                ...rest,
                                ...(total === NONE ? {} : { total }),
                                ...(isAdded ? { isCumulative } : {}),
                            });
                        }}
                    />

                    {/* Each period with the ones before */}
                    <Show
                        when={
                            chart().form !== "number" &&
                            Layout.period(options.layout) !== undefined &&
                            isAddable(chart().total ?? NONE)
                        }
                    >
                        <ObjectLayoutOptionsRow
                            icon="trending-up"
                            title={locale().render(t.context("label")`Running total`)}
                        >
                            <Switch
                                size="sm"
                                checked={chart().isCumulative === true}
                                onCheckedChange={(isCumulative) => {
                                    const { isCumulative: _isCumulative, ...rest } = chart();
                                    change({ ...rest, ...(isCumulative ? { isCumulative } : {}) });
                                }}
                            />
                        </ObjectLayoutOptionsRow>
                    </Show>
                </>
            )}
        </Show>
    );
}
