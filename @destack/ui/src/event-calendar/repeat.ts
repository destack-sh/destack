import { PlainDate, Repeat, TimeZone } from "@destack/schema";
import { CalendarEvent } from "./event.ts";

/** A changed repeat of a repeating event and what it may change. */
export class CalendarRepeatChange {
    /** The repeating event. */
    readonly event: CalendarEvent;
    /** The date the changed repeat would start on. */
    readonly recurrenceId: PlainDate;
    /** The repeat where it stood. */
    readonly repeat: CalendarEvent;
    /** The repeat where the person left it. */
    readonly moved: CalendarEvent;
    /** Whether it is the series' first repeat, before which none happen. */
    readonly isFirst: boolean;
    /** The time zone the series' wall times repeat in. */
    readonly #timeZone: string;

    /** Describe a repeat's change from where it stood to where the person left it. */
    constructor(
        event: CalendarEvent,
        recurrenceId: PlainDate,
        repeat: CalendarEvent,
        moved: CalendarEvent,
        timeZone: string,
    ) {
        // record the change and the zone it happened in
        this.event = event;
        this.recurrenceId = recurrenceId;
        this.repeat = repeat;
        this.moved = moved;
        this.isFirst = recurrenceId === CalendarEvent.first(event, timeZone);
        this.#timeZone = timeZone;
    }

    /** What the person changed: where the repeat stands, how long it runs, or anything else. */
    get kind(): "move" | "resize" | "edit" {
        // compare the lengths of repeats of one kind, then where they start
        const { repeat, moved } = this;
        const isSameKind = CalendarEvent.isTimed(repeat) === CalendarEvent.isTimed(moved);
        if (isSameKind && CalendarEvent.length(repeat) !== CalendarEvent.length(moved)) {
            return "resize";
        }

        return isSameKind && repeat.start !== moved.start ? "move" : "edit";
    }

    /** Change this repeat alone: the series without its date, and an event of its own. */
    only(key: string): readonly [CalendarEvent, CalendarEvent] {
        return [CalendarEvent.skip(this.event, this.recurrenceId), { ...this.moved, key }];
    }

    /** Change every repeat: the series moved as this repeat moved, at the repeat's new length. */
    all(): CalendarEvent {
        // move the series by the wall minutes from the repeat's place to its new one
        const zone = this.#timeZone;
        const placed = CalendarEvent.repeatOn(this.event, this.recurrenceId, zone);
        const travel = CalendarEvent.travel(placed, this.moved, zone);
        const series = CalendarEvent.shiftSeries(this.event, travel, zone, this.recurrenceId);

        // end it as long after its start as the repeat, in time or in days
        const { moved } = this;
        if (CalendarEvent.isTimed(series) && CalendarEvent.isTimed(moved)) {
            return { ...series, end: series.start + moved.end - moved.start };
        } else if (!CalendarEvent.isTimed(series) && !CalendarEvent.isTimed(moved)) {
            const days = PlainDate.daysUntil(moved.start, moved.end);

            return { ...series, end: PlainDate.add(series.start, { days }) };
        }
        // start a series that changed between times and whole days as many days later as the repeat
        else {
            return this.#converted();
        }
    }

    /** Read the series between times and whole days, from its first date on. */
    #converted(): CalendarEvent {
        // move the first date by the days the repeat moved
        const zone = this.#timeZone;
        const { moved } = this;
        const first = CalendarEvent.first(this.event, zone);
        const days = PlainDate.daysUntil(this.recurrenceId, CalendarEvent.first(moved, zone));
        const date = PlainDate.add(first, { days });
        const repeat = Repeat.move(CalendarEvent.repeat(this.event), first, date);

        // start it at the repeat's wall time, or over as many days
        if (CalendarEvent.isTimed(moved)) {
            const { timeZone = zone } = moved;
            const time = TimeZone.time(timeZone, moved.start);
            const start = TimeZone.instant(timeZone, date, time);

            return { ...moved, repeat, start, end: start + moved.end - moved.start };
        }
        const length = PlainDate.daysUntil(moved.start, moved.end);

        return { ...moved, repeat, start: date, end: PlainDate.add(date, { days: length }) };
    }

    /** Change this repeat and the later ones: the series ended the day before, and a new one. */
    following(key: string): readonly [CalendarEvent, CalendarEvent] {
        // refuse the first repeat, whose following ones are all of them
        if (this.isFirst) {
            throw new TypeError(`calendar repeat '${this.recurrenceId}' is its series' first`);
        }

        // end the series the day before this repeat
        const zone = this.#timeZone;
        const first = CalendarEvent.first(this.event, zone);
        const repeat = CalendarEvent.repeat(this.event);
        const { before, after } = Repeat.split(repeat, first, this.recurrenceId);
        const ended = { ...this.event, repeat: before };

        // go on from the moved repeat, once when it is the last
        const since = CalendarEvent.first(this.moved, zone);
        const continued = {
            ...this.moved,
            key,
            ...(after === undefined
                ? {}
                : { repeat: Repeat.move(after, this.recurrenceId, since) }),
        };

        return [ended, continued];
    }
}

/** A removed repeat of a repeating event and what it may remove. */
export class CalendarRepeatRemoval {
    /** The repeating event. */
    readonly event: CalendarEvent;
    /** The date the removed repeat would start on. */
    readonly recurrenceId: PlainDate;
    /** The repeat where it stands. */
    readonly repeat: CalendarEvent;
    /** Whether it is the series' first repeat, before which none happen. */
    readonly isFirst: boolean;
    /** The time zone the series' wall times repeat in. */
    readonly #timeZone: string;

    /** Describe a repeat the person removed. */
    constructor(event: CalendarEvent, recurrenceId: PlainDate, timeZone: string) {
        // record the removal and the zone it happened in
        this.event = event;
        this.recurrenceId = recurrenceId;
        this.repeat = CalendarEvent.repeatOn(event, recurrenceId, timeZone);
        this.isFirst = recurrenceId === CalendarEvent.first(event, timeZone);
        this.#timeZone = timeZone;
    }

    /** Remove this repeat alone: the event with this repeat left out. */
    only(): CalendarEvent {
        return CalendarEvent.skip(this.event, this.recurrenceId);
    }

    /** Remove this repeat and the later ones: the event ended the day before. */
    following(): CalendarEvent {
        // refuse the first repeat, whose following ones are all of them
        if (this.isFirst) {
            throw new TypeError(`calendar repeat '${this.recurrenceId}' is its series' first`);
        }

        // end the series the day before this repeat
        const first = CalendarEvent.first(this.event, this.#timeZone);
        const repeat = CalendarEvent.repeat(this.event);
        const { before } = Repeat.split(repeat, first, this.recurrenceId);

        return { ...this.event, repeat: before };
    }

    /** Remove every repeat: the repeating event, which the handler removes. */
    all(): CalendarEvent {
        return this.event;
    }
}
