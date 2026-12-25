import { t } from "@destack/locale";
import { PlainDate, PlainTime, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import { color, space, weight } from "@destack/theme/tokens.stylex";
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

/** The days a date picker offers above its calendar, counted from today. */
const PRESETS = [
    { label: t.context("option")`Today`, days: 0 },
    { label: t.context("option")`Tomorrow`, days: 1 },
    { label: t.context("option")`In one week`, days: 7 },
] as const;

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

/** Render a preset: its label, described by its day. */
function DatePickerPreset(properties: {
    /** What people call the day, such as "Tomorrow". */
    readonly label: string;
    /** The day. */
    readonly day: PlainDate;
    /** Take the day. */
    readonly onPick: (day: PlainDate) => void;
}): JSX.Element {
    const locale = useLocale();
    const id = createUniqueId();

    return (
        <Button
            variant="ghost"
            size="sm"
            xstyle={styles.preset}
            aria-label={properties.label}
            aria-describedby={id}
            onClick={() => properties.onPick(properties.day)}
        >
            {properties.label}
            <span id={id} {...style.attrs(styles.day)}>
                {locale().plainDate(properties.day, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                })}
            </span>
        </Button>
    );
}

/** Render a date picker's presets above its calendar. */
function DatePickerDays(properties: DatePickerCalendarProperties): JSX.Element {
    // read today in the reader's time zone once the view knows the time
    const locale = useLocale();
    const now = useNow();
    const today = (): PlainDate | undefined => {
        const time = now();

        return time === undefined ? undefined : TimeZone.date(locale().timeZone, time);
    };

    return (
        <>
            {/* Presets */}
            <div data-slot="date-picker-presets" {...style.attrs(styles.presets)}>
                <Show when={today()}>
                    {(start) => (
                        <For each={PRESETS}>
                            {(preset) => (
                                <DatePickerPreset
                                    label={locale().render(preset.label)}
                                    day={PlainDate.add(start(), { days: preset.days })}
                                    onPick={(day) => pickDay(properties, day, locale().timeZone)}
                                />
                            )}
                        </For>
                    )}
                </Show>
            </div>

            {/* Calendar */}
            <Calendar
                xstyle={styles.calendar}
                selected={dayOf(properties, locale().timeZone)}
                onSelect={(picked) => pickDay(properties, picked, locale().timeZone)}
            />
        </>
    );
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

/** Pick a day, or none, as a date picker's value: an instant keeps its time, else midnight. */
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
    // pick an instant on the day at its time, else at midnight
    else {
        const { value } = properties;
        const time = value === undefined ? PlainTime.of(0) : TimeZone.time(zone, value);
        properties.onPick(TimeZone.instant(zone, day, time));
    }
}
