import { Duration, type Period, PlainDate, schema, TimeZone } from "@destack/schema";
import type { Environment } from "@destack/environment";
import { Placeholder } from "../sql/index.ts";
import { DatabaseError } from "../error/error.ts";
import type { Comparable } from "./condition.ts";

/** Microseconds per millisecond. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/** The prefix of the placeholders that read the time, followed by their scale, offset and unit. */
const NOW = "now";

/** A placeholder's name as a time: its scale or `date`, its offset and its rounding unit. */
const NAME = /^now(\d+|date)_(-?\d+)(?:_(day|week|month))?$/u;

/** The calendar units a time rounds down to. */
const UNIT = schema.enum(["day", "week", "month"]);

/** The milliseconds of a day. */
const DAY_MILLISECONDS = 86_400_000;

/** The last date four-digit years write, past every date a field holds. */
const LAST_DATE = "9999-12-31";

/** The step from the start of each unit to the next one's. */
const NEXT: Readonly<Record<NowUnit, Period>> = {
    day: { days: 1 },
    week: { weeks: 1 },
    month: { months: 1 },
};

/** The calendar units a time rounds down to, as Elasticsearch's date math rounds `now/d`. */
export type NowUnit = schema.Infer<typeof UNIT>;

/** The compared field's units: its units per millisecond, or `date` for calendar dates. */
export type NowScale = number | "date";

/** The moment relative times read from, and the time zone their days fall in. */
export interface Moment {
    /** The time, in milliseconds. */
    readonly now: number;
    /** The time zone days, weeks and months start in, such as Europe/Zurich. */
    readonly timeZone: string;
}

/** The verbs of moments. */
export const Moment = {
    /** Read an environment's moment: its clock's time in its time zone. */
    of(environment: Pick<Environment, "clock" | "timeZone">): Moment {
        return { now: environment.clock.now(), timeZone: environment.timeZone };
    },

    /** Read a time's placeholder at a moment, refusing a placeholder of another value. */
    read(moment: Moment, name: string): Comparable {
        const time = Now.parse(name);
        if (time === undefined) {
            throw DatabaseError.of(
                "QUERY_INVALID",
                `placeholder '${name}' is invalid: missing value`,
            );
        }

        return time.at(moment);
    },
};

/** The time a condition compares a field to: now, at an offset, rounded down to a unit. */
export class Now extends Placeholder {
    /** The offset from the time, in milliseconds, its whole days by the calendar after rounding. */
    readonly offset: number;
    /** The compared field's units: 1 for milliseconds, 1,000 for microseconds, `date` for dates. */
    readonly scale: NowScale;
    /** The unit the time rounds down to before the offset, absent to read it exactly. */
    readonly unit: NowUnit | undefined;

    /** Read the time at an offset, rounded down to a unit, in a field's units. */
    constructor(offset = 0, scale: NowScale = 1, unit?: NowUnit) {
        // name the placeholder by the scale, the offset and the unit
        super(`${NOW}${String(scale)}_${String(offset)}${unit === undefined ? "" : `_${unit}`}`);
        this.offset = offset;
        this.scale = scale;
        this.unit = unit;
    }

    /** Read a placeholder's name as a time, absent for any other placeholder. */
    static parse(name: string): Now | undefined {
        // read the scale, the offset and the unit from the name, none from any other
        const match = NAME.exec(name);
        if (match === null) {
            return undefined;
        }

        // build the time from its scale, offset and unit
        const [, scale, offset, unit] = match;

        return new Now(
            Number(offset),
            scale === "date" ? "date" : Number(scale),
            unit === undefined ? undefined : UNIT.parse(unit),
        );
    }

    /** Whether it reads the time itself, which always changes, not the start of a day. */
    get isExact(): boolean {
        return this.unit === undefined && this.scale !== "date";
    }

    /** Read the last value a field holds, past which nothing comes due. */
    get last(): number | PlainDate {
        return this.scale === "date" ? LAST_DATE : Number.MAX_SAFE_INTEGER;
    }

    /** Read the time a duration earlier. */
    minus(duration: Duration): Now {
        return new Now(this.offset - Duration.milliseconds(duration), this.scale, this.unit);
    }

    /** Read the time a duration later. */
    plus(duration: Duration): Now {
        return new Now(this.offset + Duration.milliseconds(duration), this.scale, this.unit);
    }

    /** Read the time rounded down to the start of its day, ISO week or month. */
    start(unit: NowUnit): Now {
        return new Now(this.offset, this.scale, unit);
    }

    /** Read the time in microseconds, for fields such as event times. */
    microseconds(): Now {
        return new Now(this.offset, MICROSECONDS_PER_MILLISECOND, this.unit);
    }

    /** Read the time as the calendar date it falls on, for date fields. */
    date(): Now {
        return new Now(this.offset, "date", this.unit);
    }

    /** Bind the time at a moment in the field's units, rounded and dated in its time zone. */
    at(moment: Moment): number | PlainDate {
        // read it exactly at its offset, or step whole days by the calendar from its unit's start
        const days = Math.trunc(this.offset / DAY_MILLISECONDS);
        const rest = this.offset - days * DAY_MILLISECONDS;
        const instant =
            this.unit === undefined
                ? moment.now + this.offset
                : startOf(moment, this.unit, days) + rest;

        return this.scale === "date"
            ? TimeZone.date(moment.timeZone, instant)
            : instant * this.scale;
    }

    /** Read when the time takes its next value, none for an exact time, which always changes. */
    next(moment: Moment): number | undefined {
        // leave an exact time
        if (this.isExact) {
            return undefined;
        }

        // take the next day's start, less the part of a day an unrounded date is offset by
        const days = Math.trunc(this.offset / DAY_MILLISECONDS);
        const rest = this.unit === undefined ? this.offset - days * DAY_MILLISECONDS : 0;
        const shifted = { now: moment.now + rest, timeZone: moment.timeZone };

        return startOf(shifted, "day", 1) - rest;
    }

    /** Read the UTC time the time reaches or passes a field's value from, none for no value. */
    due(value: unknown, isInclusive: boolean): number | undefined {
        // read the first millisecond the time must reach, none for a value of another kind
        const reached = this.#reached(value, isInclusive);
        if (reached === undefined) {
            return undefined;
        }

        // take the first moment whose unit's start, at the offset, reaches it
        const target = reached - this.offset;
        if (this.unit === undefined) {
            return target;
        }
        const start = startOf({ now: target, timeZone: "UTC" }, this.unit, 0);
        const first = TimeZone.date("UTC", start);

        return start === target
            ? target
            : TimeZone.instant("UTC", PlainDate.add(first, NEXT[this.unit]), "00:00");
    }

    /** Read the first millisecond that reaches or passes a field's value, none for another kind. */
    #reached(value: unknown, isInclusive: boolean): number | undefined {
        // reach a date at its day's start, passing it at the next day's
        const date = PlainDate.safeParse(value).data;
        if (this.scale === "date" && date !== undefined) {
            const day = PlainDate.add(date, { days: isInclusive ? 0 : 1 });

            return TimeZone.instant("UTC", day, "00:00");
        }
        // reach a time in the field's units, passing it a millisecond later
        else if (this.scale !== "date" && typeof value === "number") {
            return isInclusive ? Math.ceil(value / this.scale) : Math.floor(value / this.scale) + 1;
        }

        return undefined;
    }
}

/** The time, which conditions compare time fields to. */
export const now = new Now();

/** Read the start of a moment's day, ISO week or month in its time zone, some days from there. */
function startOf(moment: Moment, unit: NowUnit, days: number): number {
    // step back from the moment's local date to the unit's first date, then by the days
    const date = TimeZone.date(moment.timeZone, moment.now);
    const first = PlainDate.add(startDate(date, unit), { days });

    return TimeZone.instant(moment.timeZone, first, "00:00");
}

/** Read the first date of a date's ISO week or month, the date itself for a day. */
function startDate(date: PlainDate, unit: NowUnit): PlainDate {
    if (unit === "week") {
        return PlainDate.add(date, { days: 1 - PlainDate.dayOfWeek(date) });
    } else if (unit === "month") {
        return PlainDate.with(date, { day: 1 });
    }

    return date;
}
