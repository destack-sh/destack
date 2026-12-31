import type { JsonCondition } from "@destack/db";
import type { Message } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import type { ObjectQuery } from "@destack/object/client";
import { type JsonValue, PlainDate, type PlainTime, present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import type { ViewErroredProperties } from "@destack/view/declare";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useEnvironment,
    useLocale,
    useNow,
    useQuery,
} from "@destack/view";
import { AsyncBoundary, BoundaryFailure } from "../boundary/index.ts";
import { useObjectFilter } from "./state.ts";

/** The days shown: five weeks, so each weekday is in one column of dates. */
const DAYS = 35;

/** The days of a week, one of which has its date below. */
const WEEK = 7;

/** The time a day starts at. */
const MIDNIGHT: PlainTime = "00:00";

/** The height of the bars, two lines of a list. */
const HEIGHT = "3.5rem";

/** The least height of a bar, so a day with one object shows beside a day with thousands. */
const LEAST = 6;

/** The styles of the days. */
const styles = style.create({
    days: {
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        columnGap: space[2],
        rowGap: space[1],
        flexShrink: 0,
    },
    // write the counts beside the day
    counts: {
        gridArea: "1 / 2",
        display: "flex",
        gap: space[2],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    day: { gridArea: "1 / 1", color: color.foreground, fontWeight: weight.medium },
    row: { display: "flex" },
    across: { gridColumn: "1 / -1" },
    // draw the bars over the days a person presses
    bars: { gridArea: "2 / 1 / auto / -1", height: HEIGHT, pointerEvents: "none", zIndex: 1 },
    presses: { gridArea: "2 / 1 / auto / -1" },
    stack: {
        flex: "1 1 0",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: stroke.ring,
    },
    // press anywhere in a day's column
    column: {
        all: "unset",
        flex: "1 1 0",
        minWidth: 0,
        height: HEIGHT,
        borderRadius: radius[1],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    // shade the chosen days, and today while none is
    today: { backgroundColor: color.hover },
    chosen: { backgroundColor: color.selected },
    bar: (height: string) => ({
        height,
        inlineSize: "60%",
        maxInlineSize: "10px",
        borderRadius: "2px",
        backgroundColor: `color-mix(in oklab, ${color.foreground} 28%, transparent)`,
    }),
    removal: { backgroundColor: swatch.destructiveText },
    faint: { opacity: 0.4 },
    removed: { color: swatch.destructiveText },
    cell: { flex: "1 1 0", minWidth: 0, display: "grid", placeItems: "center", height: "6px" },
    mark: {
        inlineSize: "5px",
        blockSize: "5px",
        borderRadius: radius.full,
        backgroundColor: color.foreground,
    },
    date: {
        flex: "1 1 0",
        minWidth: 0,
        overflow: "visible",
        whiteSpace: "nowrap",
        color: color.mutedForeground,
    },
});

/** One day: its date and its first and last instant. */
interface Day {
    /** The date. */
    readonly date: PlainDate;
    /** The first instant, in UTC epoch milliseconds. */
    readonly start: number;
    /** The last instant, in UTC epoch milliseconds. */
    readonly end: number;
}

/** The objects of each day, by its first instant. */
type DayCounts = ReadonlyMap<number, number>;

/** Read the first and the last day of a range of whole days, one for a day alone. */
export function wholeDays(
    [start, end]: readonly JsonValue[],
    timeZone: string,
): readonly PlainDate[] | undefined {
    if (typeof start !== "number" || typeof end !== "number") {
        return undefined;
    }

    // compare the times with the start of the first day and the end of the last
    const first = TimeZone.date(timeZone, start);
    const last = TimeZone.date(timeZone, end);
    const next = PlainDate.add(last, { days: 1 });
    const isWhole =
        start === TimeZone.instant(timeZone, first, MIDNIGHT) &&
        end === TimeZone.instant(timeZone, next, MIDNIGHT) - 1;

    return isWhole ? [...new Set([first, last])] : undefined;
}

/** Render failed counts as a mark beside the day. */
function Failed(properties: ViewErroredProperties): JSX.Element {
    return (
        <span {...style.attrs(styles.counts)}>
            <BoundaryFailure {...properties} />
        </span>
    );
}

/** The properties of a filter's days. */
export interface ObjectFilterDaysProperties {
    /** The type of the objects, whose title follows a count. */
    readonly object: ObjectType;
    /** The time field the days filter by. */
    readonly field: string;
    /** Count the objects that meet a filter by the start of their day, as `LayoutQuery.countBy`. */
    readonly count: (starts: readonly number[], filter: JsonCondition) => ObjectQuery<DayCounts>;
    /** The objects drawn in the color of a deletion, among those of a day. */
    readonly removal?: { readonly where: JsonCondition; readonly title: Message } | undefined;
    /** The times marked below their day, such as those of backups. */
    readonly marks?: readonly number[] | undefined;
}

/** Render the counts of the described day, and a bar for each day. */
function DayBars(
    properties: ObjectFilterDaysProperties & {
        /** The days, the earliest first. */
        readonly days: readonly Day[];
        /** The day whose counts are written. */
        readonly described: Day;
        /** Report whether a day is outside the chosen ones. */
        readonly isFaint: (index: number, day: Day) => boolean;
    },
): JSX.Element {
    // count the objects of each day under the other conditions
    const locale = useLocale();
    const filter = useObjectFilter();
    const starts = createMemo(() => properties.days.map(({ start }) => start));
    const others = createMemo((): JsonCondition => {
        // select the days, and the conditions of other fields
        const range = {
            gte: present(properties.days[0], "the first day").start,
            lte: present(properties.days.at(-1), "the last day").end,
        };

        return { AND: [filter.without(properties.field), { [properties.field]: range }] };
    });
    const all = useQuery(() => properties.count(starts(), others()));

    // count the removed ones apart
    const removal = untrack(() => properties.removal);
    const removed =
        removal === undefined
            ? undefined
            : useQuery(() => properties.count(starts(), { AND: [others(), removal.where] }));

    // measure a day beside the one with the most
    const countOf = ({ start }: Day) => {
        const total = all().get(start) ?? 0;
        const cut = removed?.().get(start) ?? 0;

        return { removed: cut, rest: total - cut, total };
    };
    const most = createMemo(() => Math.max(1, ...properties.days.map((day) => countOf(day).total)));
    const height = (found: number) => `${Math.max(LEAST, Math.round((100 * found) / most()))}%`;

    return (
        <>
            <span aria-live="polite" {...style.attrs(styles.counts)}>
                <span>
                    {locale().count(countOf(properties.described).total)}{" "}
                    {locale().render(properties.object.title, {
                        count: countOf(properties.described).total,
                    })}
                </span>
                <Show when={countOf(properties.described).removed > 0 ? removal : undefined}>
                    {(each) => (
                        <span {...style.attrs(styles.removed)}>
                            {locale().count(countOf(properties.described).removed)}{" "}
                            {locale().render(each().title)}
                        </span>
                    )}
                </Show>
            </span>
            <div aria-hidden="true" {...style.attrs(styles.row, styles.bars)}>
                <For each={properties.days} keyed={(day) => day.date}>
                    {(day, index) => (
                        <span
                            {...style.attrs(
                                styles.stack,
                                properties.isFaint(index(), day()) && styles.faint,
                            )}
                        >
                            <Show when={countOf(day()).removed > 0}>
                                <span
                                    {...style.attrs(
                                        styles.bar(height(countOf(day()).removed)),
                                        styles.removal,
                                    )}
                                />
                            </Show>
                            <Show when={countOf(day()).rest > 0}>
                                <span {...style.attrs(styles.bar(height(countOf(day()).rest)))} />
                            </Show>
                        </span>
                    )}
                </For>
            </div>
        </>
    );
}

/** Render the latest days as bars of their objects, a pressed or dragged range the filter. */
export function ObjectFilterDays(properties: ObjectFilterDaysProperties): JSX.Element {
    // list the days up to today, in the person's time zone
    const locale = useLocale();
    const { clock } = useEnvironment();
    const now = useNow({ minutes: 1 });
    const today = createMemo(() => TimeZone.date(locale().timeZone, now() ?? clock.now()));
    const days = createMemo(() =>
        Array.from({ length: DAYS }, (_, index): Day => {
            // end each day before the next one starts
            const { timeZone } = locale();
            const date = PlainDate.add(today(), { days: index + 1 - DAYS });
            const next = PlainDate.add(date, { days: 1 });

            return {
                date,
                start: TimeZone.instant(timeZone, date, MIDNIGHT),
                end: TimeZone.instant(timeZone, next, MIDNIGHT) - 1,
            };
        }),
    );

    // read a day by its place
    const filter = useObjectFilter();
    const dayAt = (index: number) => present(days()[index], `day '${index}' of the filter`);

    // draw the filter's range, or the one under a drag
    const [drag, setDrag] = createSignal<{ readonly from: number; readonly to: number }>();
    const isWithin = (index: number, day: Day) => {
        // draw the range under the drag, else the filter's
        const dragged = drag();
        if (dragged !== undefined) {
            const { from, to } = dragged;

            return index >= Math.min(from, to) && index <= Math.max(from, to);
        }
        const [start, end] = filter.range(properties.field) ?? [];

        return (
            typeof start === "number" &&
            typeof end === "number" &&
            day.start >= start &&
            day.end <= end
        );
    };
    const isChoosing = createMemo(() => days().some((day, index) => isWithin(index, day)));
    const choose = (from: number, to: number) => {
        // clear the range that is the filter already
        const first = dayAt(Math.min(from, to));
        const last = dayAt(Math.max(from, to));
        const [start, end] = filter.range(properties.field) ?? [];
        const isChosen = start === first.start && end === last.end;
        filter.chooseRange(properties.field, isChosen ? undefined : [first.start, last.end]);
    };

    // describe the day under the pointer or the focus, else the last chosen one, else today
    const [pointed, setPointed] = createSignal<number>();
    const described = () => {
        const chosen = days().findLastIndex((day, index) => isWithin(index, day));

        return dayAt(pointed() ?? (chosen === -1 ? DAYS - 1 : chosen));
    };
    const title = (day: Day) => {
        const options = { weekday: "short", day: "numeric", month: "long" } as const;

        return locale().capitalize(locale().nearDay(day.date, today(), options));
    };
    const isMarked = ({ start, end }: Day) =>
        properties.marks?.some((time) => time >= start && time <= end) === true;

    return (
        <div data-slot="object-filter-days" {...style.attrs(text.xs, styles.days)}>
            {/* Day */}
            <span {...style.attrs(styles.day)}>{title(described())}</span>

            {/* Counts */}
            <AsyncBoundary fallback={null} failure={Failed}>
                <DayBars
                    {...properties}
                    days={days()}
                    described={described()}
                    isFaint={(index, day) => isChoosing() && !isWithin(index, day)}
                />
            </AsyncBoundary>

            {/* Days to press */}
            <div
                {...style.attrs(styles.row, styles.presses)}
                onKeyDown={(event) => {
                    // clear the range, and leave the key to the page without one
                    if (event.key === "Escape" && filter.range(properties.field) !== undefined) {
                        event.stopPropagation();
                        filter.chooseRange(properties.field, undefined);
                    }
                }}
                onPointerLeave={() => {
                    setPointed(undefined);
                    setDrag(undefined);
                }}
            >
                <For each={days()} keyed={(day) => day.date}>
                    {(day, index) => (
                        <button
                            type="button"
                            aria-pressed={isWithin(index(), day()) ? "true" : "false"}
                            aria-label={title(day())}
                            {...style.attrs(
                                styles.column,
                                !isChoosing() && day().date === today() && styles.today,
                                isWithin(index(), day()) && styles.chosen,
                            )}
                            onFocus={() => setPointed(index())}
                            onBlur={() => setPointed(undefined)}
                            onPointerDown={() => setDrag({ from: index(), to: index() })}
                            onPointerEnter={() => {
                                setPointed(index());
                                setDrag((each) => each && { from: each.from, to: index() });
                            }}
                            onPointerUp={() => {
                                // choose a dragged range, a press of one day being a click
                                const dragged = drag();
                                setDrag(undefined);
                                if (dragged !== undefined && dragged.from !== index()) {
                                    choose(dragged.from, index());
                                }
                            }}
                            onClick={() => choose(index(), index())}
                        />
                    )}
                </For>
            </div>

            {/* Marks */}
            <Show when={properties.marks !== undefined}>
                <div aria-hidden="true" {...style.attrs(styles.row, styles.across)}>
                    <For each={days()} keyed={(day) => day.date}>
                        {(day) => (
                            <span {...style.attrs(styles.cell)}>
                                <Show when={isMarked(day())}>
                                    <span {...style.attrs(styles.mark)} />
                                </Show>
                            </span>
                        )}
                    </For>
                </div>
            </Show>

            {/* Dates */}
            <div aria-hidden="true" {...style.attrs(styles.row, styles.across)}>
                <For each={days()} keyed={(day) => day.date}>
                    {(day, index) => (
                        <span {...style.attrs(styles.date)}>
                            {index() % WEEK === 0
                                ? locale().date(day().start, { day: "numeric", month: "short" })
                                : undefined}
                        </span>
                    )}
                </For>
            </div>
        </div>
    );
}
