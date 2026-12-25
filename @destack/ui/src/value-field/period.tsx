import { argument, t } from "@destack/locale";
import type { ActionType, Timed } from "@destack/object";
import {
    canonicalize,
    type JsonObject,
    JsonValue,
    PlainDate,
    type PlainTime,
    type TimeScale,
    TimeZone,
} from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { createMemo, createSignal, type JSX, Show, useEnvironment, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { Calendar } from "../calendar/index.ts";
import { FieldContext } from "../field/state.ts";
import { Field, FieldLabel, useFieldSize } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger, usePopover } from "../popover/index.ts";
import { Switch } from "../switch/index.ts";
import { TimePicker, type TimePickerChoice } from "../time-picker/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";
import { TimeZoneCombobox } from "./zone.tsx";

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** The minutes of a day. */
const DAY_MINUTES = 24 * 60;

/** The lengths a list of ends offers, in minutes: from a short call to a working day. */
const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480] as const;

/** The styles of a period's input. */
const styles = style.create({
    period: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        minWidth: 0,
    },
    line: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
    },
    // share a line between a start and an end
    side: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        justifyContent: "flex-start",
        fontWeight: weight.regular,
        fontVariantNumeric: "tabular-nums",
    },
    icon: {
        display: "contents",
        color: color.mutedForeground,
    },
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    end: {
        marginInlineStart: "auto",
    },
    length: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        marginInlineStart: "auto",
    },
    calendar: {
        width: "auto",
    },
    whole: {
        display: "flex",
        alignItems: "center",
        width: "auto",
        gap: space[2],
    },
    // start a quiet button's word on the edge of the lines
    start: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space.controlSm})`,
    },
});

/** The properties of a period's input: a variant whose kinds place an object in time. */
type PeriodInputProperties = ValueInputProperties<
    Extract<ActionType, { readonly kind: "variant" }>
> & {
    /** The times of the objects. */
    readonly times: Timed;
};

/** Render the input of when something happens: its days, its times and its time zones. */
export function PeriodInput(properties: PeriodInputProperties): JSX.Element {
    // read the period of an object with the value
    const locale = useLocale();
    const { clock } = useEnvironment();
    const moment = () => ({ now: clock.now(), timeZone: locale().timeZone });
    const field = () => properties.times.property;

    // start different periods from the next half hour once a person asks, until they change
    const isMixed = () => properties.mixed !== false;
    const shared = createMemo(() => canonicalize([properties.value ?? null, properties.mixed]));
    const [draft, setDraft] = createSignal<JsonObject | undefined>(() => {
        shared();

        return undefined;
    });
    const row = (): JsonObject =>
        isMixed() ? (draft() ?? {}) : { [field()]: properties.value ?? null };
    const period = (): TimeScale | undefined => properties.times.period(row(), moment());
    const give = (values: JsonObject): void => properties.onValueChange(values[field()]);

    // turn each of different periods to whole days or times by the kind alone
    const convert = (kind: string): void => {
        if (isMixed()) {
            properties.onValueChange({ [properties.type.tag]: kind });
        } else {
            give(properties.times.convert(row(), kind, moment()));
        }
    };

    return (
        <Show
            when={period()}
            fallback={
                <Button
                    variant="outline"
                    size={useFieldSize()}
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    onClick={() => {
                        // show the fields in the kind different periods share, else give a first period
                        const next = properties.times.next(moment());
                        if (isMixed()) {
                            const kind = JsonValue.object(properties.value ?? {})[
                                properties.type.tag
                            ];
                            setDraft(
                                typeof kind === "string"
                                    ? properties.times.convert(next, kind, moment())
                                    : next,
                            );
                        } else {
                            give(next);
                        }
                    }}
                >
                    <Icon icon="clock" />
                    {isMixed()
                        ? locale().render(t.context("option")`Mixed`)
                        : locale().render(t.context("action")`Pick a time`)}
                </Button>
            }
        >
            {(shown) => (
                <PeriodFields
                    label={properties.label ?? properties["aria-label"]}
                    times={properties.times}
                    row={row()}
                    period={shown()}
                    disabled={properties.disabled === true}
                    give={give}
                    onKindChange={convert}
                />
            )}
        </Show>
    );
}

/** Render the fields of a period: its days, its times, whether it takes whole days, its zones. */
function PeriodFields(properties: {
    /** The name of the period. */
    readonly label: string | undefined;
    /** The times of the objects. */
    readonly times: Timed;
    /** An object with the period. */
    readonly row: JsonObject;
    /** The period, in milliseconds. */
    readonly period: TimeScale;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Take the values of another period. */
    readonly give: (values: JsonObject) => void;
    /** Take whole days or times. */
    readonly onKindChange: (kind: string) => void;
}): JSX.Element {
    // read the time zones the period starts and ends in
    const locale = useLocale();
    const fieldSize = useFieldSize();
    const { clock } = useEnvironment();
    const reader = () => locale().timeZone;
    const moment = () => ({ now: clock.now(), timeZone: reader() });
    const isWholeDay = () => properties.times.isWholeDay(properties.row);
    const zone = () => properties.times.zone(properties.row, reader());
    const endZone = () => properties.times.endZone(properties.row, reader());

    // read the days, where a whole day ends at the midnight after it
    const from = () => TimeZone.date(zone(), properties.period.start);
    const to = () => TimeZone.date(endZone(), properties.period.end - (isWholeDay() ? 1 : 0));
    const length = () => properties.period.end - properties.period.start;
    const isLong = () => length() >= DAY_MINUTES * MINUTE;

    // offer ends by their length, for periods shorter than a day
    const choices = (): TimePickerChoice[] =>
        LENGTHS.map((minutes) => ({
            time: TimeZone.time(endZone(), properties.period.start + minutes * MINUTE),
            length: minutes * MINUTE,
        }));

    // place the period anew
    const place = (start: number, end: number): void =>
        properties.give(properties.times.values(properties.row, { start, end }, moment()));

    // move the days at the same times of day
    const span = (first: PlainDate, last: PlainDate): void => {
        const { start, end } = properties.period;
        if (isWholeDay()) {
            place(
                TimeZone.instant(zone(), first, "00:00"),
                TimeZone.instant(zone(), PlainDate.add(last, { days: 1 }), "00:00"),
            );
        } else {
            const starts = TimeZone.instant(zone(), first, TimeZone.time(zone(), start));
            const ends = TimeZone.instant(endZone(), last, TimeZone.time(endZone(), end));
            place(starts, Math.max(starts, ends));
        }
    };
    const startOn = (day: PlainDate): void =>
        span(day, PlainDate.add(day, { days: PlainDate.daysUntil(from(), to()) }));
    const endOn = (day: PlainDate): void =>
        span(PlainDate.compare(day, from()) < 0 ? day : from(), day);

    // move the start with the end, and the end to its next time of day after the start
    const startAt = (time: PlainTime): void => {
        const start = TimeZone.instant(zone(), from(), time);
        place(start, start + length());
    };
    const endAt = (time: PlainTime): void =>
        properties.give(properties.times.endAt(properties.row, time, moment()));

    // take whole days, or times on the first of them
    const wholeKind = () => properties.times.kind(true);
    const timedKind = () => properties.times.kind(false);
    const isSwitched = () => wholeKind() !== undefined && timedKind() !== undefined;
    const setWholeDay = (isWhole: boolean): void => {
        const kind = isWhole ? wholeKind() : timedKind();
        if (kind !== undefined) {
            properties.onKindChange(kind);
        }
    };

    // set the time zones, together while they are the same
    const [isZoneOpen, setZoneOpen] = createSignal(false);
    const [isEndZoneOpen, setEndZoneOpen] = createSignal(false);
    const isTwoZoned = () => isEndZoneOpen() || endZone() !== zone();
    const rezone = (start: TimeZone, end: TimeZone): void =>
        properties.give(properties.times.rezone(properties.row, start, end, moment()));
    const isElsewhere = () => !isWholeDay() && (zone() !== reader() || endZone() !== reader());

    return (
        <div
            role="group"
            data-slot="period-input"
            aria-label={properties.label}
            {...style.attrs(fieldSize === "sm" ? text.chrome : text.sm, styles.period)}
        >
            <FieldContext value={null}>
                {/* Days */}
                <div {...style.attrs(styles.line)}>
                    <PeriodDay
                        label={locale().render(t.context("label")`Start date`)}
                        day={from()}
                        disabled={properties.disabled}
                        onPick={startOn}
                    />
                    <Show when={isWholeDay() || from() !== to()}>
                        <span aria-hidden="true">–</span>
                        <PeriodDay
                            label={locale().render(t.context("label")`End date`)}
                            day={to()}
                            disabled={properties.disabled}
                            onPick={endOn}
                        />
                    </Show>
                </div>

                {/* Times */}
                <Show when={!isWholeDay()}>
                    <div {...style.attrs(styles.line)}>
                        <TimePicker
                            aria-label={locale().render(t.context("label")`Start time`)}
                            required
                            xstyle={styles.side}
                            value={TimeZone.time(zone(), properties.period.start)}
                            disabled={properties.disabled}
                            onValueChange={(time) => time !== undefined && startAt(time)}
                        />
                        <span aria-hidden="true">–</span>
                        <TimePicker
                            aria-label={locale().render(t.context("label")`End time`)}
                            required
                            xstyle={styles.side}
                            value={TimeZone.time(endZone(), properties.period.end)}
                            choices={isLong() ? undefined : choices()}
                            disabled={properties.disabled}
                            onValueChange={(time) => time !== undefined && endAt(time)}
                        />
                    </div>
                </Show>

                {/* Whole days, length and time zone */}
                <div {...style.attrs(styles.line)}>
                    <Show when={isSwitched()}>
                        <Field orientation="horizontal" xstyle={styles.whole}>
                            <Switch
                                size={fieldSize}
                                checked={isWholeDay()}
                                disabled={properties.disabled}
                                onCheckedChange={setWholeDay}
                            />
                            <FieldLabel>{locale().render(t.context("label")`All day`)}</FieldLabel>
                        </Field>
                    </Show>
                    <Show when={!isWholeDay()}>
                        <span {...style.attrs(styles.length)}>{locale().duration(length())}</span>
                        <Show when={properties.times.hasZone(properties.row)}>
                            <Button
                                variant="ghost"
                                size="sm"
                                xstyle={styles.quiet}
                                aria-expanded={isZoneOpen() ? "true" : "false"}
                                aria-label={`${locale().render(t.context("label")`Time zone`)}: ${cityOf(zone())}`}
                                onClick={() => setZoneOpen((isOpen) => !isOpen)}
                            >
                                <Icon icon="globe" />
                                {cityOf(zone())}
                            </Button>
                        </Show>
                    </Show>
                </div>

                {/* Time zones */}
                <Show when={isZoneOpen() && !isWholeDay()}>
                    <TimeZoneCombobox
                        type={{ kind: "zone" }}
                        aria-label={locale().render(t.context("label")`Time zone`)}
                        mixed={false}
                        disabled={properties.disabled}
                        value={zone()}
                        onValueChange={(next) => {
                            const start = TimeZone.parse(next);
                            rezone(start, isTwoZoned() ? endZone() : start);
                        }}
                    />
                    <Show when={properties.times.hasEndZone(properties.row)}>
                        <Show
                            when={isTwoZoned()}
                            fallback={
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    xstyle={[styles.quiet, styles.start]}
                                    disabled={properties.disabled}
                                    onClick={() => setEndZoneOpen(true)}
                                >
                                    {locale().render(t.context("action")`End in another time zone`)}
                                </Button>
                            }
                        >
                            <TimeZoneCombobox
                                type={{ kind: "zone" }}
                                aria-label={locale().render(t.context("label")`End time zone`)}
                                mixed={false}
                                disabled={properties.disabled}
                                value={endZone()}
                                onValueChange={(next) => rezone(zone(), TimeZone.parse(next))}
                            />
                        </Show>
                    </Show>
                </Show>

                {/* The period on the reader's clock */}
                <Show when={isElsewhere()}>
                    <span {...style.attrs(styles.quiet)}>
                        {locale().render(t`${argument("time")} your time`, {
                            time: locale().dateRange(
                                properties.period.start,
                                properties.period.end,
                                { weekday: "short", hour: "numeric", minute: "2-digit" },
                            ),
                        })}
                    </span>
                </Show>
            </FieldContext>
        </div>
    );
}

/** Render a day as a button that opens a calendar to pick another. */
function PeriodDay(properties: {
    /** What the day is. */
    readonly label: string;
    /** The day. */
    readonly day: PlainDate;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Take a picked day. */
    readonly onPick: (day: PlainDate) => void;
}): JSX.Element {
    // write the day with its weekday
    const locale = useLocale();
    const fieldSize = useFieldSize();
    const written = () =>
        locale().plainDate(properties.day, { weekday: "short", day: "numeric", month: "short" });

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="outline"
                        size={fieldSize}
                        disabled={properties.disabled}
                        xstyle={styles.side}
                    />
                )}
                aria-label={`${properties.label}: ${written()}`}
            >
                <span {...style.attrs(styles.icon)}>
                    <Icon icon="calendar" />
                </span>
                {written()}
            </PopoverTrigger>
            <PopoverContent align="start" xstyle={styles.calendar}>
                <PeriodCalendar day={properties.day} onPick={properties.onPick} />
            </PopoverContent>
        </Popover>
    );
}

/** Render the calendar of a day's popover, which closes on a pick. */
function PeriodCalendar(properties: {
    /** The day. */
    readonly day: PlainDate;
    /** Take a picked day. */
    readonly onPick: (day: PlainDate) => void;
}): JSX.Element {
    const popover = usePopover();

    return (
        <Show when={popover.isOpen()}>
            <Calendar
                autoFocus
                selected={properties.day}
                onSelect={(day) => {
                    popover.close();
                    properties.onPick(day);
                }}
            />
        </Show>
    );
}

/** Read the city of a time zone, such as Zurich of `Europe/Zurich`. */
function cityOf(zone: TimeZone): string {
    return zone.slice(zone.lastIndexOf("/") + 1).replaceAll("_", " ");
}
