import { SectionEmpty } from "../section/index.ts";
import { state } from "@destack/theme/state";
import type { Clock } from "@destack/environment";
import { plural, t } from "@destack/locale";
import {
    canonicalize,
    type DateSpan,
    nth,
    PlainDate,
    present,
    WEEK_DAYS,
    MonthGrid,
    Segment,
} from "@destack/schema";
import * as style from "@destack/style";
import { color, radius, size, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createContext,
    createMemo,
    For,
    type JSX,
    omit,
    onCleanup,
    Show,
    untrack,
    useContext,
    useLocale,
    useEnvironment,
} from "@destack/view";
import { Draggable, Droppable } from "../drag/index.ts";
import { Sweep } from "../interaction/index.ts";
import { contentOr, mergeProperties, renderElement } from "../render/index.ts";
import { EventCalendarBackground, EventCalendarEvent, placement } from "./chip.tsx";
import {
    EVENT_TYPE,
    type EventCalendarState,
    EventCalendarDayContext,
    type EventCalendarDaysProperties,
    EventCalendarEventContext,
    type EventCalendarPartProperties,
    useEventCalendar,
    useEventCalendarDay,
    type EventCalendarView,
} from "./state.ts";
import { EventCalendarSwipe } from "./swipe.ts";
import { OfferedView } from "./view.tsx";
import { CalendarEvent } from "./event.ts";

/** The least height of a week of a month, room for a date and three events. */
const WEEK_HEIGHT = `calc(22 * ${space[1]})`;

/** The droppable of a month's days. */
const MONTH = "event-calendar-month";

/** The most dots under a date, as many as fit under its number. */
const DOTS = 3;

/** The views the part shows. */
const MONTH_VIEWS: readonly EventCalendarView[] = ["month"];

/** The width below which a month shows dots, MONTH_WIDTH in rem. */
const NARROW_QUERY = "@container event-calendar (max-width: 30rem)";

/** The styles of a month and its days. */
const styles = style.create({
    weekNumber: {
        position: "absolute",
        insetInlineStart: space[1],
        insetBlockStart: space[1],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        pointerEvents: "none",
        zIndex: 1,
    },
    month: {
        display: "grid",
        // leave a press on the days to the sweep
        userSelect: "none",
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        gridTemplateRows: "auto",
        gridAutoRows: `minmax(${WEEK_HEIGHT}, 1fr)`,
        borderBlockWidth: stroke.border,
        borderInlineWidth: { default: stroke.border, [NARROW_QUERY]: 0 },
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: { default: radius[4], [NARROW_QUERY]: 0 },
    },
    weekdays: {
        display: "grid",
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    weekday: {
        paddingBlock: space[1],
        textAlign: "center",
        color: color.mutedForeground,
    },
    weekdayName: {
        textDecoration: "none",
    },
    week: {
        position: "relative",
        display: "grid",
        rowGap: space[1],
        paddingBlockEnd: space[1],
        borderBlockEndWidth: { default: stroke.border, ":last-child": 0 },
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
    },
    cell: {
        display: "contents",
    },
    day: {
        // reach over the space below the events to the next week
        gridRow: "1 / -1",
        marginBlockEnd: `calc(-1 * ${space[1]})`,
    },
    divided: {
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    // cover the days, with the text below the events
    sweep: {
        display: "grid",
        alignContent: "end",
        gridRow: "1 / -1",
        marginBlockStart: space[1],
        overflow: "hidden",
        paddingBlock: stroke.ring,
        paddingInline: space[1],
        backgroundColor: `color-mix(in oklab, ${swatch.accentMark} 20%, transparent)`,
        color: color.foreground,
        whiteSpace: "nowrap",
        fontVariantNumeric: "tabular-nums",
        pointerEvents: "none",
        zIndex: 1,
    },
    sweepStart: {
        marginInlineStart: space[1],
        borderStartStartRadius: radius[2],
        borderEndStartRadius: radius[2],
    },
    sweepEnd: {
        marginInlineEnd: space[1],
        borderStartEndRadius: radius[2],
        borderEndEndRadius: radius[2],
    },
    weekend: {
        backgroundColor: `color-mix(in oklab, ${color.muted} 50%, transparent)`,
    },
    number: {
        gridRow: 1,
        justifySelf: "end",
        alignSelf: "start",
        marginInline: space[1],
        marginBlockStart: space[1],
        minWidth: size[1],
        borderRadius: radius.full,
        textAlign: "center",
        zIndex: 1,
    },
    // take the height of the weeks alone, without lines, over the day's events
    dotted: {
        flexGrow: 0,
        flexShrink: 0,
        overflowY: "visible",
        gridAutoRows: size[4],
        borderBlockWidth: 0,
    },
    // center a date over its dots, as wide as a finger's touch
    dottedNumber: {
        display: "grid",
        placeItems: "center",
        justifySelf: "center",
        inlineSize: size[2],
        blockSize: size[2],
        marginInline: 0,
        marginBlockStart: 0,
    },
    plain: {
        alignContent: "start",
        borderBlockEndWidth: 0,
        rowGap: 0,
        paddingBlockEnd: 0,
    },
    // set apart today where another day is chosen
    dottedToday: {
        color: swatch.accentText,
        fontWeight: weight.semibold,
    },
    dots: {
        gridRow: 2,
        display: "flex",
        justifyContent: "center",
        gap: stroke.ring,
        pointerEvents: "none",
        zIndex: 1,
    },
    dot: {
        inlineSize: space[1],
        blockSize: space[1],
        borderRadius: radius.full,
    },
    // scroll the day's events in the room below the month
    list: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: space[4],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
        paddingBlock: space[3],
    },
    listDay: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
    listDate: {
        margin: 0,
        fontWeight: weight.semibold,
    },
    listEvents: {
        display: "flex",
        flexDirection: "column",
        margin: 0,
        padding: 0,
        listStyleType: "none",
    },
    listEmpty: {
        margin: 0,
        color: color.mutedForeground,
    },
    outside: {
        color: color.mutedForeground,
    },
    today: {
        fontWeight: weight.semibold,
    },
    more: {
        justifySelf: "start",
        marginInline: { default: space[1], [NARROW_QUERY]: 0 },
        paddingInline: space[1],
        borderRadius: radius[2],
        color: color.mutedForeground,
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
        zIndex: 1,
    },
    // count in full where a day has room, else by the number alone
    full: {
        display: { default: "inline", [NARROW_QUERY]: "none" },
    },
    short: {
        display: { default: "none", [NARROW_QUERY]: "inline" },
    },
});

/** The places of a month's days and events in a week's grid. */
const places = style.create({
    columns: (days: number) => ({ gridTemplateColumns: `repeat(${String(days)}, minmax(0, 1fr))` }),
    span: (column: number, span: number, row: number) => ({
        gridColumn: `${String(column)} / span ${String(span)}`,
        gridRow: String(row),
    }),
    column: (column: number) => ({ gridColumn: String(column) }),
    days: (column: number, span: number) => ({
        gridColumn: `${String(column)} / span ${String(span)}`,
    }),
    shade: (column: number, span: number) => ({
        gridColumn: `${String(column)} / span ${String(span)}`,
        gridRow: "1 / -1",
    }),
    fill: (hue: string) => ({ backgroundColor: hue }),
    rows: (events: number) => ({
        gridTemplateRows: `repeat(${String(events + 2)}, auto) 1fr`,
    }),
});

/** The month a calendar shows: its grid of weeks, its events and the days a drag measures. */
export class EventCalendarMonthState {
    /** The calendar. */
    readonly state: EventCalendarState;
    /** The six weeks of the month from the locale's first day. */
    readonly grid: Accessor<MonthGrid>;
    /** The weeks' shown days, the hidden weekdays left out. */
    readonly weeks: Accessor<PlainDate[][]>;
    /** The days' spans of the events shown over them. */
    readonly spans: Accessor<DateSpan[]>;
    /** The days' spans of the whole-day events shaded behind them. */
    readonly shades: Accessor<DateSpan[]>;
    /** The elements of the days, which a drag measures. */
    readonly cells = new Map<PlainDate, HTMLElement>();
    /** The sweep of a new event over the days, in days since the epoch. */
    readonly #sweep: Sweep;

    /** Lay out the calendar's month, anew only when the month changes. */
    constructor(calendar: EventCalendarState, clock: Pick<Clock, "setTimeout" | "clearTimeout">) {
        // lay the month out in six weeks from the locale's first day
        this.state = calendar;
        const first = createMemo(() => PlainDate.with(calendar.date(), { day: 1 }));
        this.grid = createMemo(() => MonthGrid.of(first(), calendar.week, "fixed"));
        this.weeks = createMemo(() =>
            this.grid().weeks.map((week) => week.filter((day) => !calendar.isHidden(day))),
        );

        // read the events shown over the days, and the whole days shaded behind them
        this.spans = createMemo(() =>
            calendar
                .events()
                .filter((event) => !CalendarEvent.isBackground(event))
                .map((event) => CalendarEvent.span(event, calendar.timeZone())),
        );
        this.shades = createMemo(
            () =>
                calendar
                    .events()
                    .filter(
                        (event) =>
                            CalendarEvent.isAllDay(event) && CalendarEvent.isBackground(event),
                    )
                    .map((event) => CalendarEvent.span(event, calendar.timeZone())),
            { equals: isSameContent },
        );

        // sweep out a new event from day to day
        this.#sweep = new Sweep(
            {
                at: (x, y) => PlainDate.epochDay(this.#nearest(x, y)),
                canStart: ({ target }) => this.#dayOf(target) !== undefined,
                onSweep: ({ start, end }) =>
                    calendar.options.onCreate?.({
                        start: PlainDate.fromEpochDay(start),
                        end: PlainDate.fromEpochDay(end),
                    }),
            },
            clock,
        );
    }

    /** The days of the sweep under way, none between sweeps. */
    sweep(): DateSpan | undefined {
        const span = this.#sweep.span();

        return span === undefined
            ? undefined
            : {
                  key: "sweep",
                  start: PlainDate.fromEpochDay(span.start),
                  end: PlainDate.fromEpochDay(span.end),
              };
    }

    /** Read the handlers that create an event by a sweep over days or a double click on one. */
    attributes() {
        return mergeProperties(this.#sweep.attributes(), {
            onDblClick: ({ target }: MouseEvent) => {
                const day = this.#dayOf(target);
                if (day !== undefined) {
                    this.state.options.onCreate?.({ start: day, end: day });
                }
            },
        });
    }

    /** Find the day whose empty room is pressed, none where the calendar creates nothing. */
    #dayOf(target: EventTarget | null): PlainDate | undefined {
        const { options } = this.state;
        const isCreating = options.onCreate !== undefined && options.mode !== "availability";

        return isCreating ? [...this.cells].find(([, cell]) => cell === target)?.[0] : undefined;
    }

    /** Find the day nearest a point, as a sweep may leave the month. */
    #nearest(x: number, y: number): PlainDate {
        // measure every day
        const distances = [...this.cells].map(([day, cell]) => {
            // measure how far the point is outside the day
            const { left, right, top, bottom } = cell.getBoundingClientRect();
            const across = Math.max(left - x, 0, x - right);
            const along = Math.max(top - y, 0, y - bottom);

            return { day, distance: Math.hypot(across, along) };
        });
        const [nearest] = distances.toSorted((one, other) => one.distance - other.distance);

        return present(nearest, "the day nearest a sweep").day;
    }

    /** Report whether a drag aims at a day. */
    isTarget(day: PlainDate): boolean {
        const target = this.state.manager.targetIn(this.state.dragId(MONTH));

        return target?.kind === "cell" && target.key === day;
    }
}

/** Report whether two lists of days' spans have the same content. */
function isSameContent(one: readonly DateSpan[], other: readonly DateSpan[]): boolean {
    return one.length === other.length && canonicalize(one) === canonicalize(other);
}

/** The month the month's parts render. */
const EventCalendarMonthContext = createContext<EventCalendarMonthState | null>(null);

/** Read the month a part of the month view renders. */
export function useEventCalendarMonth(): EventCalendarMonthState {
    const month = useContext(EventCalendarMonthContext);
    if (month === null) {
        throw new TypeError("a calendar month part needs a calendar month around it");
    }

    return month;
}

/** A week of a month and its events stacked over its days. */
export interface CalendarWeek {
    /** The week's shown days. */
    readonly days: readonly PlainDate[];
    /** The week's events, stacked in rows. */
    readonly segments: Accessor<Segment<PlainDate>[]>;
}

/** The week the week's parts render. */
const EventCalendarWeekContext = createContext<CalendarWeek | null>(null);

/** Read the week a part of a month's week renders. */
export function useEventCalendarWeek(): CalendarWeek {
    const week = useContext(EventCalendarWeekContext);
    if (week === null) {
        throw new TypeError("a calendar week part needs a calendar week around it");
    }

    return week;
}

/** Render the month of the calendar's date in whole weeks: weekday names and weeks by default. */
export function EventCalendarMonth(properties: EventCalendarPartProperties): JSX.Element {
    return <OfferedView views={MONTH_VIEWS}>{() => <MonthView {...properties} />}</OfferedView>;
}

/** Render the month view while it shows. */
function MonthView(properties: EventCalendarPartProperties): JSX.Element {
    // lay the month out, and move the focused day through it by the keys
    const calendar = useEventCalendar();
    const locale = useLocale();
    const { clock } = useEnvironment();
    const month = new EventCalendarMonthState(calendar, clock);
    const measured = new Map<PlainDate, DOMRect>();
    const rest = omit(properties, "children");
    let element: HTMLElement | undefined;

    // take dropped events on the days, stepping a day along a week and a week across weeks
    void new Droppable(
        {
            id: calendar.dragId(MONTH),
            group: calendar.dragId(MONTH),
            axis: "both",
            element: () => element,
            accepts: (draggable) => calendar.accepts(draggable, "cell"),
            measure: () => {
                measured.clear();
                for (const [key, cell] of month.cells) {
                    measured.set(key, cell.getBoundingClientRect());
                }
            },
            targetAt: (x, y) => {
                const found = [...measured].find(
                    ([, bounds]) =>
                        x >= bounds.left &&
                        x <= bounds.right &&
                        y >= bounds.top &&
                        y <= bounds.bottom,
                );

                return found === undefined
                    ? undefined
                    : { kind: "cell", droppable: calendar.dragId(MONTH), key: found[0] };
            },
            step: (target, step) => {
                // move a day along the row in the text's direction, or a week across rows
                const offsets = {
                    "inline-start": -1,
                    "inline-end": 1,
                    "block-start": -WEEK_DAYS,
                    "block-end": WEEK_DAYS,
                };
                const date = target.kind === "cell" ? target.key : undefined;

                return date === undefined
                    ? undefined
                    : {
                          kind: "cell",
                          droppable: calendar.dragId(MONTH),
                          key: calendar.skipHidden(
                              PlainDate.add(date, { days: offsets[step] }),
                              offsets[step] < 0 ? -1 : 1,
                          ),
                      };
            },
            enter: (from) => from,
            describe: (target) => {
                // name a day by its full date
                if (target.kind !== "cell") {
                    throw new TypeError(`calendar day described as a ${target.kind} target`);
                }

                return {
                    kind: "label",
                    label: locale().plainDate(target.key, { dateStyle: "full" }),
                };
            },
            drop: (operation) => calendar.drop(operation),
        },
        calendar.manager,
    );

    // turn the pages by a finger's swipe
    const swipe = new EventCalendarSwipe(calendar, () => locale().direction === "rtl", clock);

    return (
        <EventCalendarMonthContext value={month}>
            {renderElement(
                "div",
                "event-calendar-month",
                rest,
                () => [styles.month, calendar.isDotted() && styles.dotted, swipe.style()],
                mergeProperties(
                    {
                        role: "grid" as const,
                        get children() {
                            return contentOr(properties, () => (
                                <>
                                    <EventCalendarWeekdayHeader />
                                    <EventCalendarDayGrid />
                                </>
                            ));
                        },
                    },
                    mergeProperties(mergeProperties(swipe.attributes(), month.attributes()), {
                        ref: (created: HTMLDivElement) => (element = created),
                        onKeyDown: (event: KeyboardEvent) =>
                            event.defaultPrevented
                                ? undefined
                                : calendar.focus.move(event, locale().direction),
                        onFocusOut: (event: FocusEvent & { readonly currentTarget: Element }) =>
                            calendar.focus.focusOut(event),
                    }),
                ),
            )}

            {/* The chosen day's events, below a month of dots */}
            <Show when={calendar.isDotted()}>
                <EventCalendarDayList />
            </Show>
        </EventCalendarMonthContext>
    );
}

/** Render the row of weekday names above the weeks. */
export function EventCalendarWeekdayHeader(properties: EventCalendarPartProperties): JSX.Element {
    // name the weekdays of the first week, the hidden ones left out
    const locale = useLocale();
    const month = useEventCalendarMonth();
    const rest = omit(properties, "children");

    return renderElement(
        "div",
        "event-calendar-weekday-header",
        rest,
        () => [styles.weekdays, places.columns(nth(month.weeks(), 0).length)],
        {
            role: "row" as const,
            get children() {
                return (
                    <For each={month.weeks()[0]}>
                        {(day) => (
                            <div role="columnheader" {...style.attrs(text.xs, styles.weekday)}>
                                <abbr
                                    title={locale().plainDate(day, { weekday: "long" })}
                                    {...style.attrs(styles.weekdayName)}
                                >
                                    {locale().plainDate(day, { weekday: "short" })}
                                </abbr>
                            </div>
                        )}
                    </For>
                );
            },
        },
    );
}

/** The properties of the list of a month's weeks. */
export interface EventCalendarDayGridProperties {
    /** Render a week's part, the default week when absent. */
    readonly children?: (week: CalendarWeek) => JSX.Element;
}

/** Render the month's weeks, each from the function given or as the default week. */
export function EventCalendarDayGrid(properties: EventCalendarDayGridProperties): JSX.Element {
    const calendar = useEventCalendar();
    const month = useEventCalendarMonth();

    return (
        <For each={month.weeks()}>
            {(days) => {
                // stack the events over the week's days
                const segments = createMemo(() => calendar.stack(month.spans(), days), {
                    equals: isSameContent,
                });
                const week = { days, segments };

                return (
                    <EventCalendarWeekContext value={week}>
                        {properties.children === undefined ? (
                            <EventCalendarWeek />
                        ) : (
                            properties.children(week)
                        )}
                    </EventCalendarWeekContext>
                );
            }}
        </For>
    );
}

/** Render a week of a month: its days with their events, and whole days shaded behind them. */
export function EventCalendarWeek(
    properties: EventCalendarDaysProperties & Omit<EventCalendarPartProperties, "children">,
): JSX.Element {
    // lay the week's days out in columns, with rows for the event limit and the link past it
    const calendar = useEventCalendar();
    const locale = useLocale();
    const month = useEventCalendarMonth();
    const { days } = useEventCalendarWeek();
    const rest = omit(properties, "children");

    return renderElement(
        "div",
        "event-calendar-week",
        rest,
        () => [
            styles.week,
            places.columns(days.length),
            calendar.isDotted() ? styles.plain : places.rows(calendar.dayMaxEvents()),
        ],
        {
            role: "row" as const,
            get children() {
                return (
                    <>
                        {/* Days */}
                        <For each={days}>
                            {(day, index) => (
                                <EventCalendarDayContext value={{ day, index }}>
                                    {properties.children === undefined ? (
                                        <EventCalendarMonthDay />
                                    ) : (
                                        properties.children({ day, index })
                                    )}
                                </EventCalendarDayContext>
                            )}
                        </For>

                        {/* The week of the year, at the row's start */}
                        <Show when={calendar.options.weekNumbers === true}>
                            <span
                                data-slot="event-calendar-week-number"
                                aria-hidden="true"
                                {...style.attrs(text.xs, styles.weekNumber)}
                            >
                                {locale().render(calendar.weekNumber(nth(days, 0)))}
                            </span>
                        </Show>

                        {/* Whole days shaded behind the events */}
                        <For each={calendar.stack(month.shades(), days)}>
                            {(segment) => {
                                const columns = () => Segment.columns(segment, days);

                                return (
                                    <EventCalendarBackground
                                        aria-hidden="true"
                                        event={calendar.eventOf(segment.key)}
                                        xstyle={places.shade(columns().start + 1, columns().span)}
                                    />
                                );
                            }}
                        </For>

                        {/* New event */}
                        <EventCalendarMonthSweep />
                    </>
                );
            },
        },
    );
}

/** Render the new event swept out over a week's days, with its dates where the event starts. */
export function EventCalendarMonthSweep(properties: EventCalendarPartProperties): JSX.Element {
    // cut the sweep to the week
    const locale = useLocale();
    const month = useEventCalendarMonth();
    const { days } = useEventCalendarWeek();
    const rest = omit(properties, "children");
    const segments = createMemo(
        () => {
            const swept = month.sweep();

            return swept === undefined
                ? []
                : Segment.stack([swept], days).map((segment) => ({ segment, swept }));
        },
        { equals: (one, other) => canonicalize(one) === canonicalize(other) },
    );

    return (
        <For each={segments()}>
            {({ segment, swept }) => {
                const columns = Segment.columns(segment, days);

                return renderElement(
                    "div",
                    "event-calendar-month-sweep",
                    rest,
                    () => [
                        text.xs,
                        styles.sweep,
                        places.days(columns.start + 1, columns.span),
                        segment.isStart && styles.sweepStart,
                        segment.isEnd && styles.sweepEnd,
                    ],
                    {
                        get children() {
                            return contentOr(properties, () =>
                                segment.isStart
                                    ? locale().plainDateRange(swept.start, swept.end, {
                                          day: "numeric",
                                          month: "short",
                                      })
                                    : null,
                            );
                        },
                    },
                );
            }}
        </For>
    );
}

/** Render a day of a month: its date, the events that start on it and a link to the rest. */
export function EventCalendarMonthDay(properties: EventCalendarPartProperties): JSX.Element {
    // mark the day a drag aims at, and measure it for drags
    const calendar = useEventCalendar();
    const month = useEventCalendarMonth();
    const { day, index } = useEventCalendarDay();
    const rest = omit(properties, "children");
    let cell: HTMLDivElement | undefined;
    onCleanup(() => {
        // forget the cell unless a new grid's cell for the day took its place first
        if (month.cells.get(day) === cell) {
            month.cells.delete(day);
        }
    });

    return (
        <div
            role="gridcell"
            aria-selected={PlainDate.equals(day, calendar.date()) ? "true" : "false"}
            {...style.attrs(styles.cell)}
        >
            {/* Background */}
            {renderElement(
                "div",
                "event-calendar-day",
                rest,
                () => [
                    state.focusInset,
                    styles.day,
                    index() > 0 && !calendar.isDotted() && styles.divided,
                    places.column(index() + 1),
                    calendar.isRestDay(day) && !calendar.isDotted() && styles.weekend,
                    month.isTarget(day) && state.target,
                ],
                mergeProperties(
                    {
                        "data-date": day,
                        get "data-target"() {
                            return month.isTarget(day) ? "" : undefined;
                        },
                    },
                    {
                        ref: (created: HTMLDivElement) => {
                            cell = created;
                            month.cells.set(day, created);
                        },
                    },
                ),
            )}
            {contentOr(properties, () => (
                <>
                    <EventCalendarDate />
                    <Show when={calendar.isDotted()} fallback={<EventCalendarDayContent />}>
                        <EventCalendarDots />
                    </Show>
                    <EventCalendarMore />
                </>
            ))}
        </div>
    );
}

/** Render a day's date, the month's tab stop, opening the day on a press. */
export function EventCalendarDate(
    properties: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class"> & {
        /** The StyleX styles applied after the date's. */
        readonly xstyle?: style.Styles;
    },
): JSX.Element {
    // focus the day's date as the month's tab stop
    const calendar = useEventCalendar();
    const locale = useLocale();
    const month = useEventCalendarMonth();
    const { day, index } = useEventCalendarDay();
    const rest = omit(properties, "children");
    const isToday = () => PlainDate.equals(day, calendar.today());
    const isChosen = () => calendar.isDotted() && PlainDate.equals(day, calendar.date());
    let date: HTMLElement | undefined;
    calendar.focus.bind(
        () => day,
        () => date,
    );

    return renderElement(
        "button",
        "event-calendar-date",
        rest,
        () => [
            calendar.isDotted() ? text.base : text.xs,
            state.hover,
            styles.number,
            calendar.isDotted() && styles.dottedNumber,
            places.column(index() + 1),
            MonthGrid.isOutside(month.grid(), day) && styles.outside,
            isToday() && (calendar.isDotted() ? styles.dottedToday : [state.checked, styles.today]),
            isChosen() && [state.checked, styles.today],
        ],
        mergeProperties(
            {
                type: "button" as const,
                get "data-today"() {
                    return isToday() ? "" : undefined;
                },
                get tabindex() {
                    return calendar.focus.isActive(day) ? 0 : -1;
                },
                get "aria-label"() {
                    return locale().plainDate(day, { dateStyle: "full" });
                },
                get children() {
                    return contentOr(properties, () => locale().number(PlainDate.day(day)));
                },
            },
            {
                ref: (created: HTMLButtonElement) => (date = created),
                onFocus: () => calendar.focus.enter(day),
                onClick: () => calendar.open(day),
            },
        ),
    );
}

/** Render the events that start on a day, up to the calendar's limit. */
export function EventCalendarDayContent(): JSX.Element {
    // read the week's stacked events that start on the day
    const calendar = useEventCalendar();
    const { day } = useEventCalendarDay();
    const { days, segments } = useEventCalendarWeek();

    return (
        <For
            each={segments().filter(
                (segment) => segment.start === day && segment.position < calendar.dayMaxEvents(),
            )}
            keyed={(segment) => calendar.segmentKey(segment)}
        >
            {(segment) => <MonthEvent segment={segment()} days={days} />}
        </For>
    );
}

/** Render a dot for each color of a day's events, up to three. */
export function EventCalendarDots(): JSX.Element {
    // read the colors of the events on the day, each once
    const calendar = useEventCalendar();
    const { day, index } = useEventCalendarDay();
    const hues = () =>
        [...new Set(calendar.eventsOn(day).map((event) => calendar.colorOf(event)))].slice(0, DOTS);

    return (
        <span
            data-slot="event-calendar-dots"
            aria-hidden="true"
            {...style.attrs(styles.dots, places.column(index() + 1))}
        >
            <For each={hues()}>
                {(hue) => <span {...style.attrs(styles.dot, places.fill(swatches[hue].mark))} />}
            </For>
        </span>
    );
}

/** Render the chosen day's events, then later days. */
export function EventCalendarDayList(): JSX.Element {
    // read the later events
    const calendar = useEventCalendar();
    const locale = useLocale();
    const upcoming = createMemo(() => calendar.upcoming());

    return (
        <div data-slot="event-calendar-day-list" {...style.attrs(text.sm, styles.list)}>
            {/* The chosen day */}
            <div aria-live="polite">
                <DaySection day={calendar.date()} events={calendar.eventsOn(calendar.date())} />
            </div>

            {/* Later days */}
            <For each={upcoming()} keyed={(entry) => entry.day}>
                {(entry) => <DaySection day={entry().day} events={entry().events} />}
            </For>

            {/* The end of the days read */}
            <Show when={calendar.status() === "complete"}>
                <p {...style.attrs(text.sm, styles.listEmpty)}>
                    {locale().render(t`No more events in these weeks`)}
                </p>
            </Show>
        </div>
    );
}

/** Render one day and its events. */
function DaySection(properties: {
    /** The day. */
    readonly day: PlainDate;
    /** The day's events, in order. */
    readonly events: readonly CalendarEvent[];
}): JSX.Element {
    // use the caller's event
    const calendar = useEventCalendar();
    const locale = useLocale();
    const Render = useContext(EventCalendarEventContext) ?? EventCalendarEvent;

    return (
        <section {...style.attrs(styles.listDay)}>
            {/* Date */}
            <h3 {...style.attrs(text.sm, styles.listDate)}>
                {locale().plainDate(properties.day, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                })}
            </h3>

            {/* Events */}
            <Show
                when={properties.events.length > 0}
                fallback={
                    <SectionEmpty status={calendar.status()}>
                        {locale().render(t.context("label")`No events`)}
                    </SectionEmpty>
                }
            >
                <ul {...style.attrs(styles.listEvents)}>
                    <For each={properties.events} keyed={(event) => event.key}>
                        {(event) => (
                            <li>
                                <Render event={event()} layout="list" isStart isEnd />
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </section>
    );
}

/** Render the link to a day's events past the limit, opening the day. */
export function EventCalendarMore(
    properties: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class"> & {
        /** The StyleX styles applied after the link's. */
        readonly xstyle?: style.Styles;
    },
): JSX.Element {
    // count the events of the day the limit leaves out
    const calendar = useEventCalendar();
    const locale = useLocale();
    const { day, index } = useEventCalendarDay();
    const { segments } = useEventCalendarWeek();
    const rest = omit(properties, "children");
    const hidden = () =>
        calendar.isDotted() ? 0 : Segment.hidden(segments(), day, calendar.dayMaxEvents());

    // count them in full, and by the number for a narrow day
    const full = () =>
        locale().render(t`${plural(hidden(), { one: "+# more", other: "+# more" })}`);
    const short = () => `+${locale().number(hidden())}`;

    return (
        <Show when={hidden() > 0}>
            {renderElement(
                "button",
                "event-calendar-more",
                rest,
                () => [
                    text.xs,
                    state.hover,
                    styles.more,
                    places.span(index() + 1, 1, calendar.dayMaxEvents() + 2),
                ],
                mergeProperties(
                    {
                        type: "button" as const,
                        get "aria-label"() {
                            return full();
                        },
                        get children() {
                            return contentOr(properties, () => (
                                <>
                                    <span {...style.attrs(styles.full)}>{full()}</span>
                                    <span {...style.attrs(styles.short)}>{short()}</span>
                                </>
                            ));
                        },
                    },
                    { onClick: () => calendar.open(day) },
                ),
            )}
        </Show>
    );
}

/** Render an event's segment in a week's row, lifted to other days by pointer, touch and Space. */
function MonthEvent(properties: {
    /** The segment of the event in the row. */
    readonly segment: Segment<PlainDate>;
    /** The shown days of the row. */
    readonly days: readonly PlainDate[];
}): JSX.Element {
    // drag the event from this part's first day to another
    const calendar = useEventCalendar();
    const Render = useContext(EventCalendarEventContext) ?? EventCalendarEvent;
    const event = () => calendar.eventOf(properties.segment.key);
    let element: HTMLElement | undefined;
    const lifted = new Draggable(
        {
            id: calendar.dragId(
                untrack(() => JSON.stringify([properties.segment.key, properties.segment.start])),
            ),
            item: untrack(() => properties.segment.key),
            type: EVENT_TYPE,
            kind: "move",
            label: () => event().title,
            element: () => element,
            home: () => ({
                kind: "cell",
                droppable: calendar.dragId(MONTH),
                key: properties.segment.start,
            }),
        },
        calendar.manager,
    );
    const draggable = untrack(() => calendar.isMovable(event())) ? lifted.attributes([" "]) : {};
    const columns = () => Segment.columns(properties.segment, properties.days);

    // forward the drag and the element to the event the caller renders
    const eventAttributes = mergeProperties(
        { ref: (created: HTMLButtonElement) => (element = created) },
        draggable,
    );

    return (
        <Render
            event={event()}
            layout="inline"
            isStart={properties.segment.isStart}
            isEnd={properties.segment.isEnd}
            data-start={properties.segment.start}
            data-end={properties.segment.end}
            {...eventAttributes}
            xstyle={[
                places.span(columns().start + 1, columns().span, properties.segment.position + 2),
                calendar.manager.isDragging(properties.segment.key) && placement.dragging,
            ]}
        />
    );
}
