import { field } from "@destack/object";
import { renderElement } from "../render/index.ts";
import { state } from "@destack/theme/state";
import { Icon } from "@destack/ui/icon";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import {
    color,
    icon,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import {
    type Accessor,
    createControllableSignal,
    createEffect,
    createMemo,
    createUniqueId,
    For,
    type JSX,
    omit,
    onSettled,
    Show,
    untrack,
    useNow,
    useLocale,
} from "@destack/view";
import { Focus, type KeyboardDelegate } from "../focus/index.ts";
import { Button } from "../button/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import type { Direction } from "@destack/locale";
import {
    PlainDate,
    TimeZone,
    type Weekday,
    Week,
    WEEK_DAYS,
    MonthGrid,
    schema,
} from "@destack/schema";
import {
    isDays,
    nextValue,
    report,
    stateOf,
    type CalendarSelection,
    type CalendarValue,
    type DayState,
} from "./selection.ts";
import { VisuallyHidden, visuallyHiddenStyle } from "../visually-hidden/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The query of a page too narrow for two months beside each other. */
const NARROW_QUERY = "@media (max-width: 47.999rem)";

/** The height of a day and of the header's buttons at each size. */
const SIZES = {
    sm: { day: size.row, button: size[1] },
    default: { day: size[3], button: size[2] },
} as const;

/** The size of a calendar. */
type CalendarSize = keyof typeof SIZES;

/** The styles of a calendar and its days. */
const styles = style.create({
    calendar: {
        position: "relative",
        display: "inline-flex",
        // stack the months where they do not fit beside each other
        flexDirection: { default: "row", [NARROW_QUERY]: "column" },
        gap: space[4],
        maxWidth: "100%",
    },
    header: {
        position: "absolute",
        insetBlockStart: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
    },
    // stand the arrows over the last month's last two columns
    above: (months: string, columns: string, day: string, button: string) => ({
        insetInlineEnd: `calc((${day} - ${button}) / 2)`,
        minWidth: `calc(2 * ${button})`,
        width: `calc(((100% - (${months} - 1) * ${space[4]}) / ${months} - ${day}) / (${columns} - 1) + ${button})`,
    }),
    month: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
        flexGrow: 1,
        minWidth: 0,
    },
    caption: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        fontWeight: weight.semibold,
    },
    captionHeight: (button: string) => ({ height: button }),
    // start the title where an icon centered in the first column starts
    captionSmall: { paddingInlineStart: `calc((${size.row} - ${icon.base}) / 2)` },
    week: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
        fontVariantNumeric: "tabular-nums",
    },
    grid: {
        // shrink the days where the week does not fit, and grow them with a stretched calendar
        tableLayout: "fixed",
        width: "100%",
        borderCollapse: "collapse",
    },
    // size a month by its columns, whatever width its days then stretch to
    columns: (count: string, day: string) => ({
        contain: "inline-size",
        containIntrinsicInlineSize: `calc(${count} * ${day})`,
    }),
    // widen a stretched week, so its first and last days end on the edges
    flush: (day: string) => ({
        width: `calc((100% - ${day}) * 7 / 6)`,
        marginInline: `calc((7 * ${day} - 100%) / 12)`,
    }),
    weekday: {
        paddingBottom: space[1],
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    cell: {
        textAlign: "center",
    },
    // tint today, which a chosen day fills
    today: {
        backgroundColor: swatch.accentTint,
        color: swatch.accentTintText,
        fontWeight: weight.semibold,
    },
    day: {
        position: "relative",
        width: "100%",
        fontWeight: weight.regular,
        fontVariantNumeric: "tabular-nums",
    },
    // round a day that stands alone
    alone: (day: string) => ({
        maxWidth: day,
        borderRadius: radius.full,
        marginInline: "auto",
    }),
    dayHeight: (day: string) => ({ height: day }),
    // set a dot at the foot of a marked day, quieter than its number
    marked: {
        "::after": {
            content: "''",
            position: "absolute",
            insetBlockEnd: stroke.ring,
            insetInlineStart: `calc(50% - ${stroke.ring} / 2)`,
            width: stroke.ring,
            height: stroke.ring,
            borderRadius: radius.full,
            backgroundColor: "currentColor",
            opacity: 0.5,
        },
    },
    outside: {
        color: color.mutedForeground,
        opacity: 0.6,
    },
    // round the outer corners of a range
    start: {
        borderStartStartRadius: radius.full,
        borderEndStartRadius: radius.full,
        borderStartEndRadius: 0,
        borderEndEndRadius: 0,
    },
    middle: {
        borderRadius: 0,
    },
    end: {
        borderStartStartRadius: 0,
        borderEndStartRadius: 0,
        borderStartEndRadius: radius.full,
        borderEndEndRadius: radius.full,
    },
});

/** The properties a calendar reads itself instead of passing them to its element. */
const CALENDAR_OPTIONS = [
    "mode",
    "selected",
    "defaultSelected",
    "onSelect",
    "month",
    "defaultMonth",
    "onMonthChange",
    "isDateUnavailable",
    "isDateMarked",
    "size",
    "weekStartsOn",
    "today",
    "numberOfMonths",
    "min",
    "max",
    "captionLayout",
    "showWeekNumber",
    "showOutsideDays",
    "autoFocus",
] as const;

/** The years a year picker reaches back without an earliest day. */
const YEARS_BACK = 100;

/** The years a year picker reaches ahead without a latest day. */
const YEARS_AHEAD = 10;

/** The keys that move the focused day, and the days or months each moves by. */
const MOVES: Readonly<Record<string, (day: PlainDate, isShift: boolean) => PlainDate>> = {
    ArrowUp: (day) => PlainDate.add(day, { weeks: -1 }),
    ArrowDown: (day) => PlainDate.add(day, { weeks: 1 }),
    PageUp: (day, isShift) => PlainDate.add(day, { months: isShift ? -12 : -1 }),
    PageDown: (day, isShift) => PlainDate.add(day, { months: isShift ? 12 : 1 }),
};

/** The properties people change in a calendar's controls and inspector. */
const CALENDAR_PROPERTIES = {
    numberOfMonths: field
        .integer(schema.number().int().min(1).max(3))
        .labeled(t.context("label")`months`)
        .described(t`The months shown side by side.`)
        .default(1),
    size: field
        .enum({
            sm: { title: t.context("option")`Small` },
            default: { title: t.context("option")`Default` },
        })
        .labeled(t.context("label")`size`)
        .described(t`The size of its days.`)
        .default("default"),
    captionLayout: field
        .enum({
            label: {
                title: t.context("option")`Label`,
                description: t`The month's name.`,
            },
            dropdown: {
                title: t.context("option")`Dropdown`,
                description: t`A month and a year picker.`,
            },
        })
        .labeled(t.context("label")`caption`)
        .described(t`How each month's caption reads.`)
        .default("label"),
    showWeekNumber: field
        .boolean()
        .labeled(t.context("label")`week numbers`)
        .described(t`Numbers each week in a column, by ISO 8601.`)
        .default(false),
};

/** The properties of a calendar besides its declared ones: its selection, limits and attributes. */
export type CalendarAttributes = Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "ref" | "onSelect"
> & {
    /** The month shown at first, the selection's or today's by default. */
    readonly defaultMonth?: PlainDate;
    /** The first day of the first month shown, which makes the month controlled. */
    readonly month?: PlainDate | undefined;
    /** Handle another first month being shown, by its first day. */
    readonly onMonthChange?: (month: PlainDate) => void;
    /** Report whether a day cannot be selected, beside the limits. */
    readonly isDateUnavailable?: (day: PlainDate) => boolean;
    /** Report whether a dot marks a day, such as one with events. */
    readonly isDateMarked?: (day: PlainDate) => boolean;
    /** The weekday weeks start on, 1 for Monday to 7 for Sunday, the locale's by default. */
    readonly weekStartsOn?: Weekday;
    /** The day the calendar counts as today, the page clock's by default. */
    readonly today?: PlainDate;
    /** The earliest day that can be selected or shown. */
    readonly min?: PlainDate;
    /** The latest day that can be selected or shown. */
    readonly max?: PlainDate;
    /** Whether the days of neighbouring months fill the first and last weeks, true by default. */
    readonly showOutsideDays?: boolean;
    /** Whether the focused day takes the focus once the calendar mounts. */
    readonly autoFocus?: boolean;
    /** The StyleX styles applied after the calendar's styles. */
    readonly xstyle?: style.Styles;
} & CalendarSelection;

/** The selection, focused day and months shown of a calendar, which its months and grids share. */
export class CalendarState {
    /** The calendar's properties, read for its mode, limits and change handler. */
    readonly properties: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>;
    /** The selection. */
    readonly value: Accessor<CalendarValue>;
    /** The focused day, which has the tab stop. */
    readonly focus: Focus<PlainDate>;
    /** The first month shown. */
    readonly first: Accessor<PlainDate>;
    /** Replace the selection and tell the change handler. */
    readonly #setValue: (value: CalendarValue) => void;
    /** Replace the first month shown and tell the change handler. */
    readonly #setFirst: (month: PlainDate) => void;
    /** The first month shown once every change applies, which later changes start from. */
    #month: PlainDate;
    /** The selection the person last made, which a selection from outside differs from. */
    #selected: CalendarValue = undefined;

    /** Create the state of a calendar from its properties, showing a first month at first. */
    constructor(
        properties: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>,
        week: Accessor<Week>,
        month: PlainDate,
    ) {
        // follow the controlled selection or the calendar's own
        const [value, setValue] = createControllableSignal<CalendarValue>({
            isControlled: () => "selected" in properties,
            value: () => properties.selected,
            defaultValue: untrack(() => properties.defaultSelected),
            onChange: (next) => report(properties, next),
        });
        const start = untrack(() => PlainDate.clamp(month, properties.min, properties.max));
        const [first, setFirst] = createControllableSignal<PlainDate>({
            isControlled: () => properties.month !== undefined,
            value: () => properties.month ?? start,
            defaultValue: PlainDate.with(start, { day: 1 }),
            onChange: (next) => properties.onMonthChange?.(next),
        });
        this.properties = properties;
        this.value = value;
        this.first = first;
        this.#setValue = setValue;
        this.#month = untrack(first);
        this.#setFirst = (next) => {
            this.#month = next;
            setFirst(next);
        };

        // follow a month set from outside
        createEffect(first, (next) => {
            this.#month = next;
        });

        // focus the start day, bringing the month of each focused day into view
        this.focus = new Focus({
            delegate: new CalendarDelegate(properties, week, () => start),
            mode: "roving",
            onChange: (day) => this.#show(day),
        });

        // bring a selection set from outside into view, such as a day typed into a date picker
        createEffect(
            value,
            (next) => {
                const day = firstOf(next);
                if (next !== this.#selected && day !== undefined) {
                    this.moveTo(day);
                }
            },
            { defer: true },
        );
    }

    /** The focused day. */
    focused(): PlainDate {
        return this.focus.active() ?? PlainDate.with(this.first(), { day: 1 });
    }

    /** The number of months shown side by side. */
    count(): number {
        return this.properties.numberOfMonths;
    }

    /** The months shown, from the first. */
    shown(): PlainDate[] {
        return Array.from({ length: this.count() }, (_, index) =>
            PlainDate.add(this.first(), { months: index }),
        );
    }

    /** Report whether a day cannot be selected: outside the limits or unavailable by the owner. */
    isUnavailable(day: PlainDate): boolean {
        return (
            isOutsideRange(day, this.properties.min, this.properties.max) ||
            this.properties.isDateUnavailable?.(day) === true
        );
    }

    /** Report whether moving the months shown by a step still shows an allowed day. */
    canShift(step: number): boolean {
        // read the first and last day the moved months show
        const { min, max } = this.properties;
        const target = PlainDate.add(this.first(), { months: step });
        const end = PlainDate.add(PlainDate.add(target, { months: this.count() }), { days: -1 });

        return (
            (min === undefined || PlainDate.compare(end, min) >= 0) &&
            (max === undefined || PlainDate.compare(target, max) <= 0)
        );
    }

    /** Focus a day within the allowed days, bringing its month into view. */
    moveTo(day: PlainDate): void {
        // read the limits the calendar has now, then focus
        const target = untrack(() =>
            PlainDate.clamp(day, this.properties.min, this.properties.max),
        );
        this.focus.focus(target);
    }

    /** Move the months shown and the focus with them. */
    shift(step: number): void {
        this.#setFirst(PlainDate.add(this.#month, { months: step }));
        this.moveTo(PlainDate.add(this.focused(), { months: step }));
    }

    /** Select a day in the calendar's mode, focusing it and telling the change handler. */
    select(day: PlainDate): void {
        this.moveTo(day);
        this.#selected = nextValue(this.properties, this.value(), day);
        this.#setValue(this.#selected);
    }

    /** Move the months shown when a focused day leaves them. */
    #show(day: PlainDate): void {
        // read the months shown now
        const month = PlainDate.with(day, { day: 1 });
        const first = this.#month;
        const count = untrack(() => this.count());

        // move them back to the month before them
        if (PlainDate.compare(month, first) < 0) {
            this.#setFirst(month);
        }
        // move them on to the month after them
        else if (PlainDate.compare(month, PlainDate.add(first, { months: count - 1 })) > 0) {
            this.#setFirst(PlainDate.add(month, { months: 1 - count }));
        }
    }
}

/** The days a calendar's keys move the focus through. */
class CalendarDelegate implements KeyboardDelegate<PlainDate> {
    /** The calendar's properties, read for its limits. */
    readonly #properties: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>;
    /** The weekday weeks start on. */
    readonly #week: Accessor<Week>;
    /** The day the focus starts on. */
    readonly #start: Accessor<PlainDate>;

    /** Move through a calendar's days within its limits. */
    constructor(
        properties: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>,
        week: Accessor<Week>,
        start: Accessor<PlainDate>,
    ) {
        this.#properties = properties;
        this.#week = week;
        this.#start = start;
    }

    /** Read the day a key moves the focus to, within the allowed days. */
    target(event: KeyboardEvent, from: PlainDate, direction: Direction): PlainDate | undefined {
        const next = moveOf(event, from, this.#week(), direction);

        return next === undefined
            ? undefined
            : PlainDate.clamp(next, this.#properties.min, this.#properties.max);
    }

    /** Read the day the focus starts on. */
    first(): PlainDate {
        return this.#start();
    }

    /** Report whether a day lies within the allowed days. */
    has(day: PlainDate): boolean {
        return !isOutsideRange(day, this.#properties.min, this.#properties.max);
    }
}

/** Render a month grid of days, which arrow keys, Page Up, Page Down, Home and End move through. */
export const Calendar = defineComponent({
    name: "calendar",
    properties: CALENDAR_PROPERTIES,
    render(
        properties: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>,
    ): JSX.Element {
        // read today once mounted, so the server and the browser render the same
        const locale = useLocale();
        const now = useNow();
        const today = createMemo((): PlainDate | undefined => {
            // take the given day, else the clock's once the view knows the time
            if (properties.today !== undefined) {
                return properties.today;
            }
            const time = now();

            return time === undefined ? undefined : TimeZone.date(locale().timeZone, time);
        });

        // take the first start: the given month, the selection's, or today's once known
        const given = untrack(
            () =>
                properties.month ??
                properties.defaultMonth ??
                firstOf(
                    "selected" in properties ? properties.selected : properties.defaultSelected,
                ),
        );
        const start = createMemo<PlainDate | undefined>((previous) => previous ?? given ?? today());

        return (
            <Show when={start()} keyed>
                {(month) => <CalendarMonths calendar={properties} month={month} today={today} />}
            </Show>
        );
    },
});

/** The properties of a calendar: its look and the selection of its mode. */
export type CalendarProperties = ComponentProperties<typeof Calendar>;

/** Render a started calendar's months from its first month, marking today once known. */
function CalendarMonths(properties: {
    /** The calendar's properties. */
    readonly calendar: RenderProperties<CalendarAttributes, typeof CALENDAR_PROPERTIES>;
    /** The first month shown at first. */
    readonly month: PlainDate;
    /** The day it is, absent before the view knows the time. */
    readonly today: Accessor<PlainDate | undefined>;
}): JSX.Element {
    // read the locale's direction and week, and the calendar's state
    const calendar = untrack(() => properties.calendar);
    const locale = useLocale();
    const week = (): Week =>
        calendar.weekStartsOn === undefined
            ? locale().week
            : { ...locale().week, firstDay: calendar.weekStartsOn };
    const dates = new CalendarState(
        calendar,
        week,
        untrack(() => properties.month),
    );
    const today = untrack(() => properties.today);

    // focus the focused day once mounted when asked
    onSettled(() => {
        if (calendar.autoFocus === true) {
            dates.focus.enter(dates.focused());
        }
    });

    return renderElement(
        "div",
        "calendar",
        omit(calendar, ...CALENDAR_OPTIONS),
        [text.xs, styles.calendar],
        {
            onFocusOut: (event) => dates.focus.focusOut(event),
            get children() {
                return (
                    <>
                        <CalendarHeader
                            direction={locale().direction}
                            size={calendar.size}
                            months={calendar.numberOfMonths}
                            columns={calendar.showWeekNumber ? 8 : 7}
                            canMove={(step) => dates.canShift(step)}
                            onMove={(step) => dates.shift(step)}
                        />
                        <For each={dates.shown()}>
                            {(month) => (
                                <CalendarMonth
                                    month={month}
                                    size={calendar.size}
                                    layout={calendar.captionLayout}
                                    columns={calendar.showWeekNumber ? 8 : 7}
                                    min={calendar.min}
                                    max={calendar.max}
                                    onPick={(picked) =>
                                        dates.moveTo(
                                            PlainDate.add(dates.focused(), {
                                                months: monthsBetween(month, picked),
                                            }),
                                        )
                                    }
                                >
                                    {(captionId) => (
                                        <CalendarGrid
                                            captionId={captionId}
                                            size={calendar.size}
                                            isMarked={(day) =>
                                                calendar.isDateMarked?.(day) === true
                                            }
                                            weeks={MonthGrid.of(month, week(), "fit").weeks}
                                            week={week()}
                                            month={month}
                                            focus={dates.focus}
                                            stateOf={(day) => stateOf(calendar, dates.value(), day)}
                                            today={today()}
                                            weekNumbers={calendar.showWeekNumber}
                                            outsideDays={calendar.showOutsideDays !== false}
                                            isDisabled={(day) => dates.isUnavailable(day)}
                                            isAutoFocused={calendar.autoFocus === true}
                                            onSelect={(day) => dates.select(day)}
                                        />
                                    )}
                                </CalendarMonth>
                            )}
                        </For>
                    </>
                );
            },
        },
    );
}

/** Count the months from one month to another. */
function monthsBetween(from: PlainDate, to: PlainDate): number {
    return (
        (PlainDate.year(to) - PlainDate.year(from)) * 12 +
        (PlainDate.month(to) - PlainDate.month(from))
    );
}

/** Render one month: its caption, as its name or a month and year picker, over its grid. */
function CalendarMonth(properties: {
    /** The first day of the month. */
    readonly month: PlainDate;
    /** The size of its days. */
    readonly size: CalendarSize;
    /** How the caption reads. */
    readonly layout: "label" | "dropdown";
    /** The columns of the grid, its week numbers included. */
    readonly columns: number;
    /** The earliest day allowed. */
    readonly min: PlainDate | undefined;
    /** The latest day allowed. */
    readonly max: PlainDate | undefined;
    /** Handle the person picking another month or year. */
    readonly onPick: (month: PlainDate) => void;
    /** Render the month's grid, named by the caption's id. */
    readonly children: (captionId: string) => JSX.Element;
}): JSX.Element {
    // label the month and list the months and years its pickers offer
    const locale = useLocale();
    const captionId = createUniqueId();
    const name = (month: PlainDate, options: Intl.DateTimeFormatOptions): string =>
        locale().plainDate(month, options);
    const years = (): number[] => {
        // span the years around the shown month
        const center = PlainDate.year(properties.month);
        const from =
            properties.min === undefined ? center - YEARS_BACK : PlainDate.year(properties.min);
        const to =
            properties.max === undefined ? center + YEARS_AHEAD : PlainDate.year(properties.max);

        return Array.from({ length: to - from + 1 }, (_, index) => from + index);
    };
    const isAllowed = (month: PlainDate): boolean =>
        !isOutsideRange(
            month,
            properties.min === undefined ? undefined : PlainDate.with(properties.min, { day: 1 }),
            properties.max,
        );

    return (
        <div
            data-slot="calendar-month"
            {...style.attrs(
                styles.month,
                styles.columns(String(properties.columns), SIZES[properties.size].day),
            )}
        >
            <h2
                id={captionId}
                aria-live="polite"
                data-slot="calendar-caption"
                {...style.attrs(
                    text.sm,
                    styles.caption,
                    styles.captionHeight(SIZES[properties.size].button),
                    properties.size === "sm" && styles.captionSmall,
                )}
            >
                <Show
                    when={properties.layout === "dropdown"}
                    fallback={name(properties.month, { month: "long", year: "numeric" })}
                >
                    <span {...style.attrs(visuallyHiddenStyle())}>
                        {name(properties.month, { month: "long", year: "numeric" })}
                    </span>
                    <Select
                        aria-label={locale().render(t.context("label")`Month`)}
                        value={String(PlainDate.month(properties.month))}
                        onValueChange={(month) =>
                            properties.onPick(
                                PlainDate.with(properties.month, { month: Number(month) }),
                            )
                        }
                    >
                        <For each={Array.from({ length: 12 }, (_, index) => index + 1)}>
                            {(month) => (
                                <SelectItem
                                    value={String(month)}
                                    disabled={
                                        !isAllowed(PlainDate.with(properties.month, { month }))
                                    }
                                >
                                    {name(PlainDate.with(properties.month, { month }), {
                                        month: "short",
                                    })}
                                </SelectItem>
                            )}
                        </For>
                    </Select>
                    <Select
                        aria-label={locale().render(t.context("label")`Year`)}
                        value={String(PlainDate.year(properties.month))}
                        onValueChange={(year) =>
                            properties.onPick(
                                PlainDate.with(properties.month, { year: Number(year) }),
                            )
                        }
                    >
                        <For each={years()}>
                            {(year) => <SelectItem value={String(year)}>{year}</SelectItem>}
                        </For>
                    </Select>
                </Show>
            </h2>
            {properties.children(captionId)}
        </div>
    );
}

/** The month a calendar's grid shows, the focused day and how each day stands. */
interface CalendarGridProperties {
    /** The id of the caption naming the month. */
    readonly captionId: string;
    /** The size of its days. */
    readonly size: CalendarSize;
    /** Report whether a dot marks a day. */
    readonly isMarked: (day: PlainDate) => boolean;
    /** The weeks shown, each of seven days. */
    readonly weeks: readonly (readonly PlainDate[])[];
    /** A day of the month shown. */
    readonly month: PlainDate;
    /** The focused day, which the keys move. */
    readonly focus: Focus<PlainDate>;
    /** Read how a day stands in the selection. */
    readonly stateOf: (day: PlainDate) => DayState;
    /** The day it is, absent before the view knows the time. */
    readonly today: PlainDate | undefined;
    /** Report whether a day is unavailable. */
    readonly isDisabled: (day: PlainDate) => boolean;
    /** Handle a day being chosen. */
    readonly onSelect: (day: PlainDate) => void;
    /** Whether a column numbers each week. */
    readonly weekNumbers: boolean;
    /** Whether the days of neighbouring months fill the first and last weeks. */
    readonly outsideDays: boolean;
    /** The weeks of the locale, which number the rows. */
    readonly week: Week;
    /** Whether the focused day takes the focus once shown, as `autofocus` marks it. */
    readonly isAutoFocused: boolean;
}

/** Render the grid of the month shown, which keys move through. */
function CalendarGrid(properties: CalendarGridProperties): JSX.Element {
    const locale = useLocale();

    return (
        <table
            role="grid"
            aria-labelledby={properties.captionId}
            onKeyDown={(event) => properties.focus.move(event, locale().direction)}
            {...style.attrs(
                styles.grid,
                !properties.weekNumbers && styles.flush(SIZES[properties.size].day),
            )}
        >
            <CalendarWeekdays
                week={properties.weeks[0] ?? []}
                size={properties.size}
                weekNumbers={properties.weekNumbers}
            />
            <tbody>
                <For each={properties.weeks}>
                    {(row) => (
                        <tr>
                            <Show when={properties.weekNumbers}>
                                <th scope="row" {...style.attrs(text.xs, styles.week)}>
                                    {Week.weekOfYear(properties.week, row[0] ?? properties.month)}
                                </th>
                            </Show>
                            <For each={row}>
                                {(day) => (
                                    <Show
                                        when={
                                            properties.outsideDays ||
                                            PlainDate.month(day) ===
                                                PlainDate.month(properties.month)
                                        }
                                        fallback={<td {...style.attrs(styles.cell)} />}
                                    >
                                        <CalendarCell
                                            day={day}
                                            size={properties.size}
                                            isMarked={properties.isMarked(day)}
                                            month={properties.month}
                                            focus={properties.focus}
                                            state={properties.stateOf(day)}
                                            isToday={
                                                properties.today !== undefined &&
                                                PlainDate.equals(day, properties.today)
                                            }
                                            isDisabled={properties.isDisabled(day)}
                                            isAutoFocused={properties.isAutoFocused}
                                            onSelect={properties.onSelect}
                                        />
                                    </Show>
                                )}
                            </For>
                        </tr>
                    )}
                </For>
            </tbody>
        </table>
    );
}

/** Render the header row of weekdays, abbreviated and labelled in full. */
function CalendarWeekdays(properties: {
    /** A week of the month, whose days name the columns. */
    readonly week: readonly PlainDate[];
    /** The size of the days, a small one's columns named by a letter. */
    readonly size: CalendarSize;
    /** Whether a column numbers each week. */
    readonly weekNumbers: boolean;
}): JSX.Element {
    const locale = useLocale();

    return (
        <thead>
            <tr>
                <Show when={properties.weekNumbers}>
                    <th scope="col" {...style.attrs(text.xs, styles.weekday)}>
                        <VisuallyHidden>{locale().render(t.context("label")`Week`)}</VisuallyHidden>
                    </th>
                </Show>
                <For each={properties.week}>
                    {(day) => (
                        <th
                            scope="col"
                            abbr={locale().plainDate(day, { weekday: "long" })}
                            {...style.attrs(text.xs, styles.weekday)}
                        >
                            {locale().plainDate(day, {
                                weekday: properties.size === "sm" ? "narrow" : "short",
                            })}
                        </th>
                    )}
                </For>
            </tr>
        </thead>
    );
}

/** Render the buttons that move the months shown back and forth. */
function CalendarHeader(properties: {
    /** The reading direction, which turns the arrows. */
    readonly direction: Direction;
    /** The size of the calendar. */
    readonly size: CalendarSize;
    /** The months shown side by side. */
    readonly months: number;
    /** The columns of a month, its week numbers included. */
    readonly columns: number;
    /** Report whether the months can move by a number of months. */
    readonly canMove: (months: number) => boolean;
    /** Handle a move by a number of months. */
    readonly onMove: (months: number) => void;
}): JSX.Element {
    const locale = useLocale();
    const isRightToLeft = (): boolean => properties.direction === "rtl";

    return (
        <div
            data-slot="calendar-header"
            {...style.attrs(
                styles.header,
                styles.above(
                    String(properties.months),
                    String(properties.columns),
                    SIZES[properties.size].day,
                    SIZES[properties.size].button,
                ),
            )}
        >
            <Button
                variant="ghost"
                size={properties.size}
                isIconOnly
                aria-label={locale().render(t`Go to the previous month`)}
                data-slot="calendar-previous"
                disabled={!properties.canMove(-1)}
                onClick={() => properties.onMove(-1)}
            >
                <Icon icon={isRightToLeft() ? "chevron-right" : "chevron-left"} />
            </Button>
            <Button
                variant="ghost"
                size={properties.size}
                isIconOnly
                aria-label={locale().render(t`Go to the next month`)}
                data-slot="calendar-next"
                disabled={!properties.canMove(1)}
                onClick={() => properties.onMove(1)}
            >
                <Icon icon={isRightToLeft() ? "chevron-left" : "chevron-right"} />
            </Button>
        </div>
    );
}

/** Render one day of the grid as a button named by its full date. */
function CalendarCell(properties: {
    readonly day: PlainDate;
    readonly size: CalendarSize;
    readonly isMarked: boolean;
    readonly month: PlainDate;
    readonly focus: Focus<PlainDate>;
    readonly state: DayState;
    readonly isToday: boolean;
    readonly isDisabled: boolean;
    readonly isAutoFocused: boolean;
    readonly onSelect: (day: PlainDate) => void;
}): JSX.Element {
    // read how the day stands in the month and the selection, taking the focus as the keys reach it
    const locale = useLocale();
    let element: HTMLButtonElement | undefined;
    properties.focus.bind(
        () => properties.day,
        () => element,
    );
    const isOutside = (): boolean =>
        PlainDate.month(properties.day) !== PlainDate.month(properties.month);
    const isSelected = (): boolean => properties.state !== "none";
    const isMiddle = (): boolean => properties.state === "middle";
    const isSolid = (): boolean => isSelected() && !isMiddle();

    return (
        <td aria-selected={isSelected() ? "true" : undefined} {...style.attrs(styles.cell)}>
            <Button
                variant="ghost"
                isIconOnly
                tabindex={properties.focus.isActive(properties.day) ? 0 : -1}
                autofocus={
                    properties.isAutoFocused && properties.focus.isActive(properties.day)
                        ? true
                        : undefined
                }
                aria-label={locale().plainDate(properties.day, { dateStyle: "full" })}
                aria-current={properties.isToday ? "date" : undefined}
                disabled={properties.isDisabled}
                data-day={properties.day}
                data-range={
                    isSelected() && properties.state !== "selected" ? properties.state : undefined
                }
                data-outside={isOutside() ? "" : undefined}
                ref={(button) => (element = button)}
                onFocus={() => properties.focus.enter(properties.day)}
                onClick={() => properties.onSelect(properties.day)}
                xstyle={[
                    state.unframed,
                    properties.size === "sm" && text.xs,
                    styles.day,
                    styles.dayHeight(SIZES[properties.size].day),
                    properties.isMarked && styles.marked,
                    (properties.state === "none" || properties.state === "selected") &&
                        styles.alone(SIZES[properties.size].day),
                    isOutside() && styles.outside,
                    properties.isToday && styles.today,
                    isSolid() && state.checked,
                    properties.state === "start" && styles.start,
                    isMiddle() && [state.selected, styles.middle],
                    properties.state === "end" && styles.end,
                ]}
            >
                {locale().plainDate(properties.day, { day: "numeric" })}
            </Button>
        </td>
    );
}

/** Report whether a date lies outside the earliest and latest dates allowed. */
function isOutsideRange(
    date: PlainDate,
    earliest: PlainDate | undefined,
    latest: PlainDate | undefined,
): boolean {
    return !PlainDate.equals(PlainDate.clamp(date, earliest, latest), date);
}

/** Read the day a key moves the focus to, mirroring left and right in right-to-left text. */
function moveOf(
    event: KeyboardEvent,
    focused: PlainDate,
    week: Week,
    direction: Direction,
): PlainDate | undefined {
    // step a day along the reading direction
    const step = direction === "rtl" ? -1 : 1;
    if (event.key === "ArrowRight") {
        return PlainDate.add(focused, { days: step });
    } else if (event.key === "ArrowLeft") {
        return PlainDate.add(focused, { days: -step });
    }
    // the start and end of the week
    else if (event.key === "Home") {
        return Week.startOf(week, focused);
    } else if (event.key === "End") {
        return PlainDate.add(Week.startOf(week, focused), { days: WEEK_DAYS - 1 });
    }
    // weeks, months and years
    else {
        return MOVES[event.key]?.(focused, event.shiftKey);
    }
}

/** Read the first selected day of a value, where the calendar opens. */
function firstOf(value: CalendarValue): PlainDate | undefined {
    if (value === undefined) {
        return undefined;
    } else if (isDays(value)) {
        return value[0];
    } else {
        return typeof value === "string" ? value : value.from;
    }
}
