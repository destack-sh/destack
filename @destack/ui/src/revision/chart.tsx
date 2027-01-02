import { Expression, type JsonCondition } from "@destack/db";
import { installation } from "@destack/installation/object";
import { t } from "@destack/locale";
import { Period, revision } from "@destack/object";
import { canonicalize, isSameList, type PlainDate, present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    type JSX,
    type LayoutQuery,
    Show,
    useClient,
    useAppearance,
    useEnvironment,
    useLocale,
    useNow,
    useQuery,
} from "@destack/view";
import type { ActivitySessionRow } from "../activity/index.ts";
import { ObjectChartPlot, type ObjectChartPoint } from "../object-chart/plot.tsx";
import { useChartSelection } from "../object-chart/selection.ts";
import { useInstallations } from "../installation/index.ts";
import { bar } from "../shell/bands.stylex.ts";

/** The fewest days shown, so a bar stays narrow. */
const LEAST_DAYS = 14;

/** The name of the column with a change's day. */
const DAY = "$day";

/** The styles of the chart. */
const styles = style.create({
    // leave most of the page to the changes
    chart: {
        display: "flex",
        flexShrink: 0,
        flexDirection: "column",
        boxSizing: "border-box",
        blockSize: `calc(${space[8]} * 3.5)`,
        // end at the edge of the rows, past the plot's margin
        paddingInlineStart: bar.inset,
        paddingInlineEnd: `calc(${bar.inset} - ${space[1]})`,
        paddingBlockStart: bar.inset,
    },
});

/** Render the changes of each day as a bar, stacked by app. */
export function RevisionChart(properties: {
    /** The changes listed below. */
    readonly query: LayoutQuery<ActivitySessionRow>;
    /** The condition of the counted changes. */
    readonly within: JsonCondition;
}): JSX.Element {
    // list the days up to today
    const locale = useLocale();
    const { clock } = useEnvironment();
    const now = useNow("day");
    const today = createMemo(() => TimeZone.date(locale().timeZone, now() ?? clock.now()));
    const days = createMemo(() => Period.around("day", today(), locale().week, "past"), {
        equals: isSameList,
    });
    const startOf = (day: PlainDate) => TimeZone.instant(locale().timeZone, day, "00:00");

    // count the changes of each day by the package of their objects
    const client = useClient({ revision });
    const { packageId: column } = present(revision.typeColumns("parent"), "the changed object");
    const counts = useQuery(() =>
        client.revision.aggregate({
            where: { AND: [properties.query.filter(), properties.within] },
            extras: { [DAY]: Expression.bucket(Expression.column("endedAt"), days().map(startOf)) },
            groupBy: [DAY, column],
            values: { count: { function: "count" } },
        }),
    );

    // color the changes of each app
    const installations = useInstallations();
    const appearance = useAppearance(installation);
    const points = createMemo((): readonly ObjectChartPoint[] => {
        // add up the changes by day and app
        const title = locale().render(t.context("label")`Space`);
        const totals = new Map<string, number>();
        const changed = new Set<unknown>();
        for (const { group, values } of counts()) {
            const id = group[column];
            const own = typeof id === "string" && installations().has(id) ? id : "";
            const key = `${canonicalize(group[DAY])} ${own}`;
            totals.set(key, (totals.get(key) ?? 0) + values.count);
            changed.add(group[DAY]);
        }

        // show the days since the first change
        const first = days().findIndex((day) => changed.has(startOf(day)));
        const last = days().length - LEAST_DAYS;
        const shown = days().slice(first === -1 ? last : Math.min(first, last));

        // stack the apps, then the space in gray
        const series = [
            ...[...installations()].map(([id, row]) => {
                const { title: group, color: hue } = appearance(row);

                return {
                    id,
                    group,
                    fill: hue === undefined ? color.foreground : swatches[hue].mark,
                };
            }),
            { id: "", group: title, fill: color.mutedForeground },
        ];

        return shown.flatMap((day, index) => {
            const start = startOf(day);
            const own = series.map((each) => ({
                ...each,
                value: totals.get(`${canonicalize(start)} ${each.id}`) ?? 0,
            }));

            return own.map(({ group, fill, value }) => ({
                period: Period.short("day", day, locale()),
                isCurrent: index === shown.length - 1,
                isEmpty: own.every((each) => each.value === 0),
                group,
                fill,
                value,
                range: [start, startOf(Period.next("day", day)) - 1],
            }));
        });
    });

    // list the changes of a pressed day alone
    const selection = useChartSelection(properties.query);
    const select = (point: ObjectChartPoint | undefined) => {
        const own = point === undefined ? undefined : selection.ofPeriod("endedAt", point);
        if (own === undefined) {
            properties.query.select(undefined);
        } else {
            selection.toggle(own);
        }
    };

    return (
        <div data-slot="revision-chart" {...style.attrs(styles.chart)}>
            <Show when={points()}>
                {(loaded) => (
                    <ObjectChartPlot
                        points={loaded()}
                        label={locale().render(t.context("title")`History`)}
                        form="bar"
                        selected={properties.query.selection()?.title}
                        onSelect={select}
                    />
                )}
            </Show>
        </div>
    );
}
