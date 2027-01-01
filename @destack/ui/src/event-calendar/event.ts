import type { IconName } from "@destack/icon";
import type { Hue } from "@destack/style";
import {
    type DateSpan,
    Duration,
    PlainDate,
    PlainTime,
    Repeat,
    type TimeScale,
    TimeZone,
} from "@destack/schema";

/** The milliseconds of a day, from which a timed event shows among the all-day ones. */
const DAY = Duration.milliseconds({ days: 1 });

/** The milliseconds of a minute. */
const MINUTE = 60_000;

/** The minutes of a day on the wall clock. */
const DAY_MINUTES = 24 * 60;

/** The days two zones' dates of one instant differ by at most, their offsets 26 hours apart. */
const ZONE_DAYS = 2;

/** The first day of epoch time, which wall minutes count from. */
const EPOCH: PlainDate = "1970-01-01";

/** The milliseconds of an hour, which a whole-day event moved into the hours runs for. */
const HOUR = Duration.milliseconds({ hours: 1 });

/** How an event shows, after FullCalendar: as an event, or as shading behind the others. */
export type CalendarEventDisplay = "auto" | "background";

/** The fields every event has, over whole days or over a time. */
interface CalendarEventFields<Time> {
    /** The event's key. */
    readonly key: string;
    /** The event's title. */
    readonly title: string;
    /** The start: the first day, or an instant in epoch milliseconds. */
    readonly start: Time;
    /** The end: the last day, or an instant at or after the start. */
    readonly end: Time;
    /** The event's color, blue by default. */
    readonly color?: Hue;
    /** The icon before its title, such as a task's status, none by default. */
    readonly icon?: IconName;
    /** Whether the person may move and resize the event, true by default. */
    readonly isMovable?: boolean;
    /** Whether the person may remove the event, true by default. */
    readonly isRemovable?: boolean;
    /** How the event shows, as an event by default. */
    readonly display?: CalendarEventDisplay;
    /** When it repeats from its first day, once when absent. */
    readonly repeat?: Repeat;
    /** The key of the calendar it belongs to, whose color and display it takes. */
    readonly source?: string;
    /** The key of the resource it belongs to, such as a person, whose column it shows in. */
    readonly resource?: string;
}

/** An event after JSCalendar: over whole days from dates, or over a time from instants. */
export type CalendarEvent =
    | CalendarEventFields<PlainDate>
    | (CalendarEventFields<number> & {
          /** The IANA time zone its wall times repeat and move in, the calendar's by default. */
          readonly timeZone?: string;
      });

/** An event before its caller keys it, such as a copy the person drops or a draft they type. */
export type CalendarEventDraft = CalendarEvent extends infer Each
    ? Each extends CalendarEvent
        ? Omit<Each, "key">
        : never
    : never;

/** An event over a time, its start and end instants. */
export type TimedCalendarEvent = Extract<CalendarEvent, { readonly start: number }>;

/** What a new event covers: whole days with the last one included, or a time. */
export type CalendarSpan = Omit<DateSpan, "key"> | TimeScale;

/** The verbs of spans. */
export const CalendarSpan = {
    /** Report whether a span covers a time rather than whole days. */
    isTimed(span: CalendarSpan): span is TimeScale {
        return typeof span.start === "number";
    },
};

/** One time an event happens: the event itself, or one of its repeats. */
export interface CalendarOccurrence {
    /** The event as it happens this time, keyed by its repeat. */
    readonly event: CalendarEvent;
    /** The repeating event, none for an event that happens once. */
    readonly of: CalendarEvent | undefined;
    /** The date of the series the repeat falls on. */
    readonly recurrenceId: PlainDate;
}

/** The verbs of events. */
export const CalendarEvent = {
    /** Report whether an event runs over a time rather than whole days. */
    isTimed(event: CalendarEvent): event is TimedCalendarEvent {
        return typeof event.start === "number";
    },

    /** Report whether an event shows among the all-day ones: over whole days, or a day or more. */
    isAllDay(event: CalendarEvent): boolean {
        return !CalendarEvent.isTimed(event) || event.end - event.start >= DAY;
    },

    /** Read how long an event runs, in milliseconds, or in days after its first. */
    length(event: CalendarEvent): number {
        return CalendarEvent.isTimed(event)
            ? event.end - event.start
            : PlainDate.daysUntil(event.start, event.end);
    },

    /** Report whether an event shows as shading behind the others. */
    isBackground(event: CalendarEvent): boolean {
        return event.display === "background";
    },

    /** Read an event's order in a day: whole-day events first, then timed ones by start. */
    order(event: CalendarEvent): number {
        return CalendarEvent.isTimed(event) ? event.start : Number.NEGATIVE_INFINITY;
    },

    /** Read an event's days in a zone, its last day included. */
    span(event: CalendarEvent, timeZone: string): DateSpan {
        // read a timed event's days, or an all-day event's dates
        if (CalendarEvent.isTimed(event)) {
            const last = Math.max(event.end - 1, event.start);

            return {
                key: event.key,
                start: TimeZone.date(timeZone, event.start),
                end: TimeZone.date(timeZone, last),
            };
        } else {
            return { key: event.key, start: event.start, end: event.end };
        }
    },

    /** Move an event by wall-clock minutes in its zone, whole days for one over whole days. */
    shift(event: CalendarEvent, minutes: number, timeZone: string): CalendarEvent {
        return shifterOf(event, timeZone)(minutes);
    },

    /** Move an event to a time, or to a day at the same wall time. */
    startAt(event: CalendarEvent, start: number | PlainDate, timeZone: string): CalendarEvent {
        if (typeof start === "number") {
            return CalendarEvent.timedAt(event, start);
        }
        const days = PlainDate.daysUntil(CalendarEvent.first(event, timeZone), start);

        return CalendarEvent.shift(event, days * DAY_MINUTES, timeZone);
    },

    /** Read a series' repeat on one of its dates. */
    repeatOn(event: CalendarEvent, date: PlainDate, timeZone: string): CalendarEvent {
        // move the series to the date at its wall times
        const days = PlainDate.daysUntil(CalendarEvent.first(event, timeZone), date);

        return repeatOf(event.key, shifterOf(event, timeZone)(days * DAY_MINUTES), date);
    },

    /** Read the day a series starts on in the zone its wall times repeat in. */
    first(event: CalendarEvent, timeZone: string): PlainDate {
        return CalendarEvent.isTimed(event)
            ? TimeZone.date(event.timeZone ?? timeZone, event.start)
            : event.start;
    },

    /** Report whether an event touches a range of dates in a zone. */
    isIn(
        event: CalendarEvent,
        range: { readonly from: PlainDate; readonly to: PlainDate },
        timeZone: string,
    ): boolean {
        const span = CalendarEvent.span(event, timeZone);

        return (
            PlainDate.compare(span.end, range.from) >= 0 &&
            PlainDate.compare(span.start, range.to) <= 0
        );
    },

    /** List the times an event happens in a range of dates: once, or each repeat. */
    occurrences(
        event: CalendarEvent,
        range: { readonly from: PlainDate; readonly to: PlainDate },
        timeZone: string,
    ): CalendarOccurrence[] {
        // take an event that happens once while it touches the range
        const span = CalendarEvent.span(event, timeZone);
        const { repeat } = event;
        if (repeat === undefined) {
            return CalendarEvent.isIn(event, range, timeZone)
                ? [{ event, of: undefined, recurrenceId: span.start }]
                : [];
        }

        // list the repeats that start near the range
        const first = CalendarEvent.first(event, timeZone);
        const shift = shifterOf(event, timeZone);
        const isLocal = !CalendarEvent.isTimed(event) || (event.timeZone ?? timeZone) === timeZone;
        const length = PlainDate.daysUntil(span.start, span.end);
        const margin = isLocal ? 0 : ZONE_DAYS;
        const near = Repeat.dates(
            repeat,
            first,
            PlainDate.add(range.from, { days: -length - margin }),
            PlainDate.add(range.to, { days: margin }),
        );

        // move the event to each date in the range
        return near.flatMap((date): CalendarOccurrence[] => {
            // place the repeat, and check it where a far zone moves it off its date
            const days = PlainDate.daysUntil(first, date);
            const placed = repeatOf(event.key, shift(days * DAY_MINUTES), date);
            const isShown =
                (isLocal && PlainDate.compare(date, range.from) >= 0) ||
                CalendarEvent.isIn(placed, range, timeZone);

            return isShown ? [{ event: placed, of: event, recurrenceId: date }] : [];
        });
    },

    /** Read the wall minutes between two events' starts, or their days where one is whole-day. */
    travel(from: CalendarEvent, to: CalendarEvent, timeZone: string): number {
        // count the wall minutes in the zone the first event's times are in
        if (CalendarEvent.isTimed(from) && CalendarEvent.isTimed(to)) {
            const zone = from.timeZone ?? timeZone;

            return wallMinutesOf(to.start, zone) - wallMinutesOf(from.start, zone);
        }
        // else count the days between their first days
        else {
            const days = PlainDate.daysUntil(
                CalendarEvent.span(from, timeZone).start,
                CalendarEvent.span(to, timeZone).start,
            );

            return days * DAY_MINUTES;
        }
    },

    /** Move an event as another moved: by its wall minutes, or its days for a whole-day event. */
    along(
        event: CalendarEvent,
        from: CalendarEvent,
        to: CalendarEvent,
        timeZone: string,
    ): CalendarEvent {
        // move a timed event by the travel, and a whole-day one by the days the start moved
        const travel = CalendarEvent.travel(from, to, timeZone);
        const minutes = CalendarEvent.isTimed(event)
            ? travel
            : Math.floor(travel / DAY_MINUTES) * DAY_MINUTES;
        const first = CalendarEvent.first(event, timeZone);

        return CalendarEvent.shiftSeries(event, minutes, timeZone, first);
    },

    /** Move a series by wall minutes, its repeat with one of its dates. */
    shiftSeries(
        event: CalendarEvent,
        minutes: number,
        timeZone: string,
        anchor: PlainDate,
    ): CalendarEvent {
        // move the anchor date by the days the series' start moves on the wall clock
        const moved = shifterOf(event, timeZone)(minutes);
        const days = PlainDate.daysUntil(
            CalendarEvent.first(event, timeZone),
            CalendarEvent.first(moved, timeZone),
        );
        const { repeat } = event;

        return repeat === undefined
            ? moved
            : {
                  ...moved,
                  repeat: Repeat.move(repeat, anchor, PlainDate.add(anchor, { days })),
              };
    },

    /** Read an event as a timed one from an instant: at its length, or an hour for whole days. */
    timedAt(event: CalendarEvent, at: number): CalendarEvent {
        const length = CalendarEvent.isTimed(event) ? event.end - event.start : HOUR;

        return { ...fieldsOf(event), start: at, end: at + length };
    },

    /** Read an event as one over whole days from a date, as many days as it covers in a zone. */
    allDayFrom(event: CalendarEvent, date: PlainDate, timeZone: string): CalendarEvent {
        const span = CalendarEvent.span(event, timeZone);
        const days = PlainDate.daysUntil(span.start, span.end);

        return { ...fieldsOf(event), start: date, end: PlainDate.add(date, { days }) };
    },

    /** Read an event as a draft of a new one that happens once, without its key and repeats. */
    draft(event: CalendarEvent): CalendarEventDraft {
        const { key: _key, repeat: _repeat, ...draft } = event;

        return draft;
    },

    /** Leave one date out of a series, refusing an event that happens once. */
    skip(event: CalendarEvent, date: PlainDate): CalendarEvent {
        return { ...event, repeat: Repeat.skip(CalendarEvent.repeat(event), date) };
    },

    /** Read when a series repeats, refusing an event that happens once. */
    repeat(event: CalendarEvent): Repeat {
        if (event.repeat === undefined) {
            throw new TypeError(`calendar event '${event.key}' happens once`);
        }

        return event.repeat;
    },
};

/** Read the fields an event takes into another kind: all but its times and repeats. */
function fieldsOf(
    event: CalendarEvent,
): Omit<CalendarEventFields<never>, "start" | "end" | "repeat"> {
    return {
        key: event.key,
        title: event.title,
        ...(event.color === undefined ? {} : { color: event.color }),
        ...(event.display === undefined ? {} : { display: event.display }),
        ...(event.source === undefined ? {} : { source: event.source }),
        ...(event.resource === undefined ? {} : { resource: event.resource }),
    };
}

/** Read a series moved to a date as that repeat: keyed by the date, without the series' repeat. */
function repeatOf(series: string, moved: CalendarEvent, date: PlainDate): CalendarEvent {
    const { repeat: _repeat, ...single } = moved;

    return { ...single, key: `${series}@${date}` };
}

/** Build the move of an event by wall minutes, its wall times read once for every repeat. */
function shifterOf(event: CalendarEvent, timeZone: string): (minutes: number) => CalendarEvent {
    // move a timed event's ends by the minutes on the wall clock of its zone
    if (CalendarEvent.isTimed(event)) {
        const zone = event.timeZone ?? timeZone;
        const start = wallOf(event.start, zone);
        const end = wallOf(event.end, zone);

        return (minutes) => ({ ...event, start: start(minutes), end: end(minutes) });
    }
    // move a whole-day event's dates, refusing a move within a day
    else {
        return (minutes) => {
            if (minutes % DAY_MINUTES !== 0) {
                throw new RangeError(
                    `calendar event '${event.key}' over whole days moved by '${String(minutes)}' minutes`,
                );
            }
            const days = minutes / DAY_MINUTES;

            return {
                ...event,
                start: PlainDate.add(event.start, { days }),
                end: PlainDate.add(event.end, { days }),
            };
        };
    }
}

/** Read an instant's wall time once, as the instant some wall minutes later. */
function wallOf(at: number, zone: string): (minutes: number) => number {
    // read the wall date and minutes, and the milliseconds past the minute
    const date = TimeZone.date(zone, at);
    const into = PlainTime.minutes(TimeZone.time(zone, at));
    const past = ((at % MINUTE) + MINUTE) % MINUTE;

    return (minutes) => {
        // carry whole days into the date and the rest into the time
        const total = into + minutes;
        const days = Math.floor(total / DAY_MINUTES);
        const time = PlainTime.of(total - days * DAY_MINUTES);

        return TimeZone.instant(zone, PlainDate.add(date, { days }), time) + past;
    };
}

/** Read an instant's place on the wall clock of a zone, in minutes since the epoch's first day. */
function wallMinutesOf(at: number, zone: string): number {
    const days = PlainDate.daysUntil(EPOCH, TimeZone.date(zone, at));

    return days * DAY_MINUTES + PlainTime.minutes(TimeZone.time(zone, at));
}
