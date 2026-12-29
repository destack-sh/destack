import { type Localization, type Message, t } from "@destack/locale";
import { DAY_START } from "@destack/object";
import { PlainDate, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { color, icon, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    createUniqueId,
    For,
    type JSX,
    Show,
    useLocale,
    useNow,
    usePageWindow,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Calendar } from "../calendar/index.ts";
import { DateField } from "../date-field/index.ts";
import { DateTimeField } from "../date-time-field/index.ts";
import { OverlaySheetEnd } from "../position/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** How far off "Later today" is, in hours, as mail apps put a message off. */
const LATER_HOURS = 3;

/** The styles of a date picker's blocks. */
const styles = style.create({
    // stack the blocks on the edges of the overlay around them, whatever room it keeps itself
    picker: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        gap: space[3],
        padding: `max(0px, calc(${space.surfaceInset} - ${inset.size}))`,
        paddingBlockStart: `max(0px, calc(${inset.top} - ${inset.size}))`,
    },
    row: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    field: {
        flexGrow: 1,
        minWidth: 0,
    },
    presets: {
        display: "grid",
    },
    // stand the days on one line, each as wide as its word
    line: {
        display: "flex",
        gap: space[1],
    },
    word: {
        flexGrow: 1,
        paddingInline: space[1],
        fontWeight: weight.regular,
    },
    // start the word and end the day on the edges of the other blocks
    preset: {
        justifyContent: "space-between",
        marginInline: `calc(-1 * ${space.controlSm})`,
        fontWeight: weight.regular,
    },
    day: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // end the word on the edge the other blocks end on
    clear: {
        justifySelf: "end",
        marginInlineEnd: `calc(-1 * ${space.controlSm})`,
    },
    // a calendar as wide as the picker around it
    calendar: {
        display: "flex",
    },
    // start and end the small days' numbers on the edges of the other blocks
    small: {
        marginInline: `calc((${icon.base} - ${size.row}) / 2)`,
        maxWidth: "none",
    },
});

/** A day a date picker picks. */
export interface DatePickerDay {
    /** The granularity of a whole day. */
    readonly granularity: "day";
    /** The chosen day, none before one is chosen. */
    readonly value: PlainDate | undefined;
    /** Handle a picked or cleared day, which ends the picking. */
    readonly onPick: (value: PlainDate | undefined) => void;
}

/** An instant a date picker picks, on a day in the reader's time zone. */
export interface DatePickerInstant {
    /** The granularity of a minute. */
    readonly granularity: "minute";
    /** The chosen instant in epoch milliseconds, none before one is chosen. */
    readonly value: number | undefined;
    /** Handle a picked or cleared instant, which ends the picking. */
    readonly onPick: (value: number | undefined) => void;
}

/** The properties of a date picker's calendar: what it picks, and whether it needs a value. */
export type DatePickerCalendarProperties = (DatePickerDay | DatePickerInstant) & {
    /** Whether it needs a value, which leaves out clearing. */
    readonly required?: boolean | undefined;
};

/** The properties of a date picker's content: its calendar's, with a typed field above it. */
export type DatePickerContentProperties = (
    | (DatePickerDay & {
          /** Handle a typed day. */
          readonly onValueChange: (value: PlainDate | undefined) => void;
      })
    | (DatePickerInstant & {
          /** Handle a typed instant. */
          readonly onValueChange: (value: number | undefined) => void;
      })
) & {
    /** The name of the typed field. */
    readonly "aria-label": string;
    /** Whether it needs a value, which leaves out clearing. */
    readonly required?: boolean | undefined;
};

/** Render a date picker's content: a typed day or instant above presets and a calendar. */
export function DatePickerContent(properties: DatePickerContentProperties): JSX.Element {
    // type a day only where the calendar is not already under a finger
    const pageWindow = usePageWindow();
    const isTyped = () => properties.granularity === "minute" || pageWindow.size() !== "compact";

    // pick the typed value on Enter
    const enter = (event: KeyboardEvent) => {
        if (event.key === "Enter" && properties.value !== undefined) {
            event.preventDefault();
            pickTyped(properties);
        }
    };

    return (
        <DatePickerBody>
            {/* Typed day or instant, then clearing */}
            <div {...style.attrs(isTyped() && styles.row)}>
                <Show when={isTyped()}>
                    <div onKeyDown={enter} {...style.attrs(styles.field)}>
                        <DatePickerContentField {...properties} />
                    </div>
                </Show>
                <DatePickerClear {...properties} />
            </div>

            {/* Presets and calendar */}
            <DatePickerDays {...properties} />
        </DatePickerBody>
    );
}

/** Render a date picker's presets and calendar, picking a day or an instant on one. */
export function DatePickerCalendar(properties: DatePickerCalendarProperties): JSX.Element {
    return (
        <DatePickerBody>
            <DatePickerDays {...properties} />
            <DatePickerClear {...properties} />
        </DatePickerBody>
    );
}

/** Render the blocks of a date picker below each other, on the same edges. */
function DatePickerBody(properties: {
    /** The blocks, the first on top. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <div data-slot="date-picker-body" {...style.attrs(styles.picker)}>
            {properties.children}
        </div>
    );
}

/** Render the button that clears a date picker's value, beside the title of a sheet. */
function DatePickerClear(properties: DatePickerCalendarProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.required !== true && properties.value !== undefined}>
            <OverlaySheetEnd>
                <Button
                    variant="ghost"
                    size="sm"
                    xstyle={styles.clear}
                    onClick={() => pickDay(properties, undefined, locale().timeZone)}
                >
                    {locale().render(t.context("action")`Clear`)}
                </Button>
            </OverlaySheetEnd>
        </Show>
    );
}

/** A day or an instant a date picker offers. */
interface Preset {
    /** What people call it, such as "Tomorrow". */
    readonly label: Message;
    /** The day, or the day and time. */
    readonly description: string;
    /** Pick it. */
    readonly pick: () => void;
}

/** Render a day as its word, as the calendar below shows the day. */
function DatePickerDayPreset(properties: Preset): JSX.Element {
    // write the label
    const locale = useLocale();
    const label = () => locale().render(properties.label);
    const id = createUniqueId();

    return (
        <Button
            variant="secondary"
            size="sm"
            xstyle={styles.word}
            aria-label={label()}
            aria-describedby={id}
            onClick={() => properties.pick()}
        >
            {label()}
            <span id={id} {...style.attrs(visuallyHiddenStyle())}>
                {properties.description}
            </span>
        </Button>
    );
}

/** Render an instant as its words and its time on a row. */
function DatePickerInstantPreset(properties: Preset): JSX.Element {
    // write the label
    const locale = useLocale();
    const label = () => locale().render(properties.label);
    const id = createUniqueId();

    return (
        <Button
            variant="ghost"
            size="sm"
            xstyle={styles.preset}
            aria-label={label()}
            aria-describedby={id}
            onClick={() => properties.pick()}
        >
            {label()}
            <span id={id} {...style.attrs(styles.day)}>
                {properties.description}
            </span>
        </Button>
    );
}

/** Render a date picker's presets above its calendar. */
function DatePickerDays(properties: DatePickerCalendarProperties): JSX.Element {
    // offer presets once the view knows the time
    const locale = useLocale();
    const now = useNow();
    const pageWindow = usePageWindow();
    const isSmall = () => pageWindow.size() !== "compact";
    const presets = () => {
        const time = now();

        return time === undefined ? [] : presetsOf(properties, time, locale());
    };

    return (
        <>
            {/* Presets */}
            <Show
                when={properties.granularity === "day"}
                fallback={
                    <div data-slot="date-picker-presets" {...style.attrs(styles.presets)}>
                        <For each={presets()}>
                            {(preset) => <DatePickerInstantPreset {...preset} />}
                        </For>
                    </div>
                }
            >
                <div data-slot="date-picker-presets" {...style.attrs(styles.line)}>
                    <For each={presets()}>{(preset) => <DatePickerDayPreset {...preset} />}</For>
                </div>
            </Show>

            {/* Calendar */}
            <Calendar
                size={isSmall() ? "sm" : "default"}
                xstyle={[styles.calendar, isSmall() && styles.small]}
                selected={dayOf(properties, locale().timeZone)}
                onSelect={(picked) => pickDay(properties, picked, locale().timeZone)}
            />
        </>
    );
}

/** List what a date picker offers above its calendar: days, or instants still to come. */
function presetsOf(
    properties: DatePickerCalendarProperties,
    now: number,
    localization: Localization,
): readonly Preset[] {
    // offer today, tomorrow and the next Monday
    const zone = localization.timeZone;
    const today = TimeZone.date(zone, now);
    const monday = PlainDate.add(today, { days: 8 - PlainDate.dayOfWeek(today) });
    const day = { weekday: "short", month: "short", day: "numeric" } as const;
    if (properties.granularity === "day") {
        const days = [
            { label: t.context("option")`Today`, date: today },
            {
                label: t.context("option")`Tomorrow`,
                date: PlainDate.add(today, { days: 1 }),
            },
            { label: t.context("option")`Next week`, date: monday },
        ];

        return days.map(({ label, date }) => ({
            label,
            description: localization.plainDate(date, day),
            pick: () => properties.onPick(date),
        }));
    }

    // offer a later hour of today, and the mornings of tomorrow and of the next Monday
    const later = Math.floor(now / HOUR + LATER_HOURS) * HOUR;
    const instants = [
        ...(TimeZone.date(zone, later) === today
            ? [{ label: t.context("option")`Later today`, instant: later }]
            : []),
        {
            label: t.context("option")`Tomorrow`,
            instant: TimeZone.instant(zone, PlainDate.add(today, { days: 1 }), DAY_START),
        },
        // leave out a Monday that is tomorrow
        ...(PlainDate.dayOfWeek(today) === 7
            ? []
            : [
                  {
                      label: t.context("option")`Next week`,
                      instant: TimeZone.instant(zone, monday, DAY_START),
                  },
              ]),
    ];

    return instants.map(({ label, instant }) => ({
        label,
        description: localization.date(instant, { ...day, hour: "numeric", minute: "2-digit" }),
        pick: () => properties.onPick(instant),
    }));
}

/** Render the typed field of a date picker's content: a day's, else an instant's. */
function DatePickerContentField(properties: DatePickerContentProperties): JSX.Element {
    // type a day
    if (properties.granularity === "day") {
        return (
            <DateField
                aria-label={properties["aria-label"]}
                required={properties.required}
                value={properties.value}
                onValueChange={(typed) => properties.onValueChange(typed)}
            />
        );
    }
    // type an instant
    else {
        return (
            <DateTimeField
                aria-label={properties["aria-label"]}
                required={properties.required}
                value={properties.value}
                onValueChange={(typed) => properties.onValueChange(typed)}
            />
        );
    }
}

/** Read the day of a date picker's value, an instant's in a time zone. */
function dayOf(properties: DatePickerCalendarProperties, zone: TimeZone): PlainDate | undefined {
    // read a day as it is
    if (properties.granularity === "day") {
        return properties.value;
    }
    // read none without an instant
    else if (properties.value === undefined) {
        return undefined;
    }
    // read the day an instant falls on
    else {
        return TimeZone.date(zone, properties.value);
    }
}

/** Pick the typed value of a date picker's content. */
function pickTyped(properties: DatePickerContentProperties): void {
    // pick a typed day
    if (properties.granularity === "day") {
        properties.onPick(properties.value);
    }
    // pick a typed instant
    else {
        properties.onPick(properties.value);
    }
}

/** Pick a day, or none, as a date picker's value: an instant keeps its time, else a morning. */
function pickDay(
    properties: DatePickerCalendarProperties,
    day: PlainDate | undefined,
    zone: TimeZone,
): void {
    // pick a day as it is
    if (properties.granularity === "day") {
        properties.onPick(day);
    }
    // clear an instant
    else if (day === undefined) {
        properties.onPick(undefined);
    }
    // pick an instant on the day at its time, else as a working day starts
    else {
        const { value } = properties;
        const time = value === undefined ? DAY_START : TimeZone.time(zone, value);
        properties.onPick(TimeZone.instant(zone, day, time));
    }
}
