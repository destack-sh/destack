import type { JsonCondition } from "@destack/db";
import { TaskGroup } from "@destack/environment";
import { type Message, t } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import type { ObjectQuery } from "@destack/object/client";
import { type JsonValue, PlainDate, type PlainTime, present, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useEnvironment,
    useLocale,
    useNow,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { useObjectFilter } from "./state.ts";

/** The days shown: five weeks, so each weekday is in one column of dates. */
const DAYS = 35;

/** The days of a week, one of which has its date below. */
const WEEK = 7;

/** The days counted at a time, which leaves connections to the rest of the page. */
const CONCURRENCY = 4;

/** The words for a day whose count failed. */
const FAILED = t.context("label")`Not loaded`;

/** The time a day starts at. */
const MIDNIGHT: PlainTime = "00:00";

/** The height of the bars, two lines of a list. */
const HEIGHT = "3.5rem";

/** The least height of a bar, so a day with one object shows beside a day with thousands. */
const LEAST = 6;

/** The styles of the days. */
const styles = style.create({
    days: { display: "grid", gap: space[1], flexShrink: 0 },
    caption: {
        display: "flex",
        gap: space[2],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    day: { color: color.foreground, fontWeight: weight.medium },
    row: { display: "flex" },
    // press anywhere in a day's column
    column: {
        all: "unset",
        flex: "1 1 0",
        minWidth: 0,
        height: HEIGHT,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: stroke.ring,
        borderRadius: radius[1],
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
        boxShadow: {
            default: null,
            ":focus-visible": `inset 0 0 0 ${stroke.ring} ${color.ring}`,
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
    cut: { backgroundColor: swatch.destructiveText },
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

/** How many objects a day has. */
interface DayCount {
    /** The objects. */
    readonly all: number;
    /** Those drawn as removed. */
    readonly removed: number;
}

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

/** Read a query until its first value. */
async function firstOf(query: ObjectQuery<number>, signal: AbortSignal): Promise<number> {
    for await (const count of query.watch(signal)) {
        return count;
    }

    throw signal.reason;
}

/** The properties of a filter's days. */
export interface ObjectFilterDaysProperties {
    /** The type of the objects, whose title follows a count. */
    readonly object: ObjectType;
    /** The time field the days filter by. */
    readonly field: string;
    /** Count the objects that meet a filter, such as `LayoutQuery.countWhere`. */
    readonly count: (filter: JsonCondition) => ObjectQuery<number>;
    /** The objects drawn in the color of a deletion, a part of those of a day. */
    readonly removal?: { readonly where: JsonCondition; readonly title: Message } | undefined;
    /** The times marked below their day, such as those of backups. */
    readonly marks?: readonly number[] | undefined;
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
    const dayAt = (index: number) => present(days()[index], `day '${index}' of the filter`);

    // count the objects of each day, and those drawn as removed
    const filter = useObjectFilter();
    const queried = createMemo(
        () =>
            days().map(({ date, start, end }) => {
                // select those of the day under the other conditions
                const { removal } = properties;
                const others = filter.without(properties.field);
                const all = { AND: [others, { [properties.field]: { gte: start, lte: end } }] };
                const removed = removal === undefined ? [] : [{ AND: [all, removal.where] }];

                return { date, queries: [all, ...removed].map((each) => properties.count(each)) };
            }),
        {
            equals: (one, other) =>
                one.every(({ queries }, index) =>
                    queries.every((query, at) => other[index]?.queries[at]?.isSame(query) === true),
                ),
        },
    );
    const [counts, setCounts] = createSignal<ReadonlyMap<PlainDate, DayCount | "failed">>(
        new Map(),
        { ownedWrite: true },
    );
    createEffect(queried, (listed) => {
        // forget the counts of another filter
        setCounts(new Map());
        const show = (date: PlainDate, count: DayCount | "failed") =>
            setCounts((shown) => new Map(shown).set(date, count));

        // mark a day whose read fails, unless the page closes
        const closing = new AbortController();
        const guard = async (date: PlainDate, read: () => Promise<void>) => {
            try {
                await read();
            } catch (error) {
                if (!closing.signal.aborted) {
                    show(date, "failed");
                    globalThis.reportError(error);
                }
            }
        };

        // follow today, and count the days before it once, the latest first
        const [current, ...earlier] = listed.toReversed();
        const rest = earlier[Symbol.iterator]();
        const tasks = TaskGroup.detached(closing.signal);
        const follow = async (signal: AbortSignal) => {
            const { date, queries } = present(current, "the last day");
            await guard(date, async () => {
                const latest: number[] = [];
                await Promise.all(
                    queries.map(async (query, index) => {
                        for await (const count of query.watch(signal)) {
                            latest[index] = count;
                            show(date, { all: latest[0] ?? 0, removed: latest[1] ?? 0 });
                        }
                    }),
                );
            });
        };
        const count = async (signal: AbortSignal) => {
            for (const { date, queries } of rest) {
                await guard(date, async () => {
                    const [all = 0, removed = 0] = await Promise.all(
                        queries.map(async (query) => await firstOf(query, signal)),
                    );
                    show(date, { all, removed });
                });
            }
        };
        untrack(() => {
            tasks.run(follow);
            for (let task = 0; task < CONCURRENCY; task += 1) {
                tasks.run(count);
            }
        });

        return () => closing.abort();
    });
    const countOf = ({ date }: Day): DayCount | undefined => {
        const found = counts().get(date);

        return found === "failed" ? undefined : found;
    };
    const restOf = (day: Day) => {
        const { all, removed } = countOf(day) ?? { all: 0, removed: 0 };

        return all - removed;
    };
    const isFailed = ({ date }: Day) => counts().get(date) === "failed";
    const most = createMemo(() => Math.max(1, ...days().map((day) => countOf(day)?.all ?? 0)));
    const height = (found: number) => `${Math.max(LEAST, Math.round((100 * found) / most()))}%`;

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
    const caption = (day: Day): readonly string[] => {
        // write a failed read, and nothing before the first
        const found = countOf(day);
        if (found === undefined) {
            return isFailed(day) ? [locale().render(FAILED)] : [];
        }

        // write how many, and how many of them are removed
        const { all, removed } = found;
        const { object, removal } = properties;
        const counted = `${locale().number(all)} ${locale().render(object.title, { count: all })}`;

        return removal === undefined || removed === 0
            ? [counted]
            : [counted, `${locale().number(removed)} ${locale().render(removal.title)}`];
    };
    const isMarked = ({ start, end }: Day) =>
        properties.marks?.some((time) => time >= start && time <= end) === true;

    return (
        <div data-slot="object-filter-days" {...style.attrs(text.xs, styles.days)}>
            {/* Day */}
            <div {...style.attrs(styles.caption)}>
                <span {...style.attrs(styles.day)}>{title(described())}</span>
                <span>{caption(described())[0]}</span>
                <span {...style.attrs(styles.removed)}>{caption(described())[1]}</span>
            </div>

            {/* Bars */}
            <div
                {...style.attrs(styles.row)}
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
                            aria-label={[title(day()), ...caption(day())].join(", ")}
                            {...style.attrs(
                                styles.column,
                                !isChoosing() && day().date === today() && styles.today,
                                isWithin(index(), day()) && styles.chosen,
                                isChoosing() && !isWithin(index(), day()) && styles.faint,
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
                        >
                            <Show when={isFailed(day())}>
                                <Icon icon="circle-alert" size="xs" />
                            </Show>
                            <Show when={(countOf(day())?.removed ?? 0) > 0}>
                                <span
                                    {...style.attrs(
                                        styles.bar(height(countOf(day())?.removed ?? 0)),
                                        styles.cut,
                                    )}
                                />
                            </Show>
                            <Show when={restOf(day()) > 0}>
                                <span {...style.attrs(styles.bar(height(restOf(day()))))} />
                            </Show>
                        </button>
                    )}
                </For>
            </div>

            {/* Marks */}
            <Show when={properties.marks !== undefined}>
                <div aria-hidden="true" {...style.attrs(styles.row)}>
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
            <div aria-hidden="true" {...style.attrs(styles.row)}>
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
