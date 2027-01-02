import { argument, t } from "@destack/locale";
import {
    Choice,
    type ObjectGroup,
    type ObjectRow,
    type ObjectTotals,
    Period,
} from "@destack/object";
import {
    isSameList,
    type JsonObject,
    PlainDate,
    present,
    TimeZone,
    WEEK_DAYS,
} from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    type JSX,
    type LayoutQuery,
    Show,
    useActionContext,
    useEnvironment,
    useLocale,
    useNow,
    useQuery,
} from "@destack/view";
import { CHART_PALETTE } from "../chart/index.ts";
import { ObjectChartLegend, useGroupFills } from "./legend.tsx";
import { ObjectChartPlot, type ObjectChartPoint, type ObjectChartPlotForm } from "./plot.tsx";
import { useChartSelection } from "./selection.ts";
import type { ObjectChartProperties } from "./value.tsx";

/** A day before every period. */
const BEFORE = PlainDate.parse("0001-01-01");
/** A day after every period. */
const NEVER = PlainDate.parse("9999-12-31");

/** The styles of the words above a trend. */
const styles = style.create({
    muted: { color: color.mutedForeground },
});

/** Follow the totals of each period around today, and of the time before the first. */
function useChartPeriods<Row extends ObjectRow>(
    query: LayoutQuery<Row>,
    grouping: Accessor<{ readonly field: string; readonly by: Period }>,
): Accessor<{
    /** The totals of the objects before the first period. */
    readonly before: readonly ObjectTotals[];
    /** The periods, without totals for a period without objects. */
    readonly periods: readonly (Pick<
        ObjectChartPoint,
        "period" | "isCurrent" | "isEmpty" | "range"
    > & {
        readonly totals: ObjectTotals | undefined;
    })[];
}> {
    // place the periods by day, a date as text and a time by the start of the day
    const locale = useLocale();
    const { clock } = useEnvironment();
    const now = useNow("day");
    const today = createMemo(() => TimeZone.date(locale().timeZone, now() ?? clock.now()));
    const isDate = () => query.catalog.type.field(grouping().field)?.type === "date";
    const startOf = (day: PlainDate) =>
        isDate() ? day : TimeZone.instant(locale().timeZone, day, "00:00");

    // read the first and the last value of a period
    const rangeOf = (day: PlainDate): ObjectChartPoint["range"] => {
        const next = Period.next(grouping().by, day);

        return isDate()
            ? [day, PlainDate.add(next, { days: -1 })]
            : [
                  TimeZone.instant(locale().timeZone, day, "00:00"),
                  TimeZone.instant(locale().timeZone, next, "00:00") - 1,
              ];
    };

    // measure the periods on both sides of today, and the time after them
    const past = () => Period.around(grouping().by, today(), locale().week, "past");
    const both = () => Period.around(grouping().by, today(), locale().week, "both");
    const starts = createMemo(
        () => {
            const days = [...new Set([...past(), ...both()])].toSorted((left, right) =>
                PlainDate.compare(left, right),
            );
            const last = present(days.at(-1), "the last period");

            return [BEFORE, ...days, Period.next(grouping().by, last)];
        },
        { equals: isSameList },
    );
    const totals = useQuery(() => query.totalsBy(grouping().field, starts().map(startOf)));
    const totalsOf = (day: PlainDate) => totals().get(startOf(day));

    // remember the field with a later object, also while a person presses a bar
    const ahead = createMemo<string | undefined>((last) => {
        const { field } = grouping();
        const isLater = starts().some((day) => day > today() && totalsOf(day) !== undefined);

        return isLater || last === field ? field : undefined;
    });

    // show both sides of today for that field, such as the due date
    return createMemo(() => {
        const periods = ahead() === grouping().field ? both() : past();
        const first = present(periods[0], "the first period");

        return {
            before: starts()
                .filter((day) => day < first)
                .flatMap((day) => totalsOf(day) ?? []),
            periods: periods.map((day, index) => ({
                period: Period.short(grouping().by, day, locale()),
                isCurrent: day <= today() && today() < (periods[index + 1] ?? NEVER),
                isEmpty: totalsOf(day) === undefined,
                range: rangeOf(day),
                totals: totalsOf(day),
            })),
        };
    });
}

/** Render how many objects are new this week, over the new ones of each day. */
export function ObjectChartTrend<Row extends ObjectRow>(
    properties: ObjectChartProperties<Row>,
): JSX.Element {
    // add up the last seven days
    const locale = useLocale();
    const periods = useChartPeriods(properties.query, () => ({ field: "createdAt", by: "day" }));
    const points = () =>
        periods().periods.map(({ totals, ...period }) => ({
            ...period,
            group: "",
            fill: CHART_PALETTE[0],
            value: totals?.count() ?? 0,
        }));
    const recent = () =>
        points()
            .slice(-WEEK_DAYS)
            .reduce((sum, { value }) => sum + value, 0);

    return (
        <Show when={recent() > 0}>
            <span {...style.attrs(text.sm, styles.muted)}>
                {locale().render(t.context("label")`${argument("count")} new in 7 days`, {
                    count: locale().number(recent()),
                })}
            </span>
            <ObjectChartPlot
                points={points()}
                label={locale().render(properties.query.layout().title)}
                form="trend"
            />
        </Show>
    );
}

/** Render what a chart measures of each period around today, as bars, lines or areas. */
export function ObjectChartTime<Row extends ObjectRow>(
    properties: ObjectChartProperties<Row> & {
        /** The time or date that places an object. */
        readonly field: string;
        /** The period of a bar or a point. */
        readonly by: Period;
    },
): JSX.Element {
    // measure the periods, and read the type of the total
    const locale = useLocale();
    const measures = useChartPeriods(properties.query, () => properties);

    // split each period by the groups inside
    const lanes = createMemo(() => properties.query.totals().groups);
    const fills = useGroupFills(properties.query, lanes, "each");
    const context = useActionContext();
    const titleOf = (group: ObjectGroup<JsonObject>) =>
        Choice.group(object(), layout(), group, context(), locale()).title;
    const object = () => properties.query.catalog.type;
    const layout = () => properties.query.layout();
    const valueOf = (totals: ObjectTotals | undefined, group?: ObjectGroup<JsonObject>) =>
        totals?.measure(properties.display.total, group) ?? 0;
    const points = createMemo(() => {
        // start a running total with the objects before the first period
        const { before, periods } = measures();
        const isCumulative = properties.display.isCumulative === true;
        const series = lanes().length === 0 ? [undefined] : lanes();
        const sums = series.map((group) =>
            isCumulative ? before.reduce((sum, totals) => sum + valueOf(totals, group), 0) : 0,
        );

        return periods.flatMap(({ totals, ...period }) =>
            series.map((group, index): ObjectChartPoint => {
                // add the period to the ones before
                const value = (sums[index] ?? 0) + valueOf(totals, group);
                if (isCumulative) {
                    sums[index] = value;
                }

                return {
                    ...period,
                    group: group === undefined ? "" : titleOf(group),
                    fill: group === undefined ? CHART_PALETTE[0] : fills(group),
                    value,
                };
            }),
        );
    });
    const form = (): ObjectChartPlotForm => {
        const { form: drawn } = properties.display;

        return drawn === "line" || drawn === "area" ? drawn : "bar";
    };
    const type = () => {
        const { total } = properties.display;

        return total === undefined ? undefined : properties.query.totals().type(total);
    };

    // list the objects of a pressed period alone, and all again beside one
    const selection = useChartSelection(properties.query);
    const select = (point: ObjectChartPoint | undefined) => {
        const own = point === undefined ? undefined : selection.ofPeriod(properties.field, point);
        if (own === undefined) {
            properties.query.select(undefined);
        } else {
            selection.toggle(own);
        }
    };
    const selected = () => {
        const current = properties.query.selection();

        return current?.field === properties.field ? current.title : undefined;
    };

    return (
        <>
            <ObjectChartLegend query={properties.query} groups={lanes()} />
            <Show when={points()}>
                {(loaded) => (
                    <ObjectChartPlot
                        points={loaded()}
                        label={locale().render(properties.query.layout().title)}
                        form={form()}
                        type={type()}
                        selected={selected()}
                        onSelect={select}
                    />
                )}
            </Show>
        </>
    );
}
