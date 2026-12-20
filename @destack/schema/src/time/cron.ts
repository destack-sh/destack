import { PlainDate, PlainTime } from "./plain.ts";
import { TimeZone } from "./zone.ts";

/** The number of fields in a five-field cron expression. */
const FIELD_COUNT = 5;

/** The maximum number of calendar days to scan for a matching cron date: 8 Gregorian years. */
const MAXIMUM_SCAN_DAYS = 2_922;

/** The minutes in an hour. */
const HOUR_MINUTES = 60;

/** The maximum days in each Gregorian month, January first, including leap February. */
const MONTH_MAXIMUM_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** The month names accepted in a cron month field, January first. */
const MONTH_NAMES: Readonly<Record<string, number>> = {
    JAN: 1,
    FEB: 2,
    MAR: 3,
    APR: 4,
    MAY: 5,
    JUN: 6,
    JUL: 7,
    AUG: 8,
    SEP: 9,
    OCT: 10,
    NOV: 11,
    DEC: 12,
};

/** The weekday names accepted in a cron day-of-week field, Sunday 0 through Saturday 6. */
const WEEKDAY_NAMES: Readonly<Record<string, number>> = {
    SUN: 0,
    MON: 1,
    TUE: 2,
    WED: 3,
    THU: 4,
    FRI: 5,
    SAT: 6,
};

/** A parsed five-field cron expression evaluated in a time zone. */
export class Cron {
    /** The matching minutes of each hour, sorted ascending. */
    readonly #minutes: readonly number[];
    /** The matching hours of each day, sorted ascending. */
    readonly #hours: readonly number[];
    /** The matching days of the month, 1 through 31. */
    readonly #days: ReadonlySet<number>;
    /** The matching months of the year, 1 through 12. */
    readonly #months: ReadonlySet<number>;
    /** The matching weekdays, Sunday 0 through Saturday 6. */
    readonly #weekdays: ReadonlySet<number>;
    /** Whether the day-of-month field restricted the match. */
    readonly #hasDayRestriction: boolean;
    /** Whether the day-of-week field restricted the match. */
    readonly #hasWeekdayRestriction: boolean;

    /** Create a parsed cron schedule from its five parsed fields. */
    private constructor(
        minutes: readonly number[],
        hours: readonly number[],
        days: ReadonlySet<number>,
        months: ReadonlySet<number>,
        weekdays: ReadonlySet<number>,
        hasDayRestriction: boolean,
        hasWeekdayRestriction: boolean,
    ) {
        // store the parsed fields
        this.#minutes = minutes;
        this.#hours = hours;
        this.#days = days;
        this.#months = months;
        this.#weekdays = weekdays;
        this.#hasDayRestriction = hasDayRestriction;
        this.#hasWeekdayRestriction = hasWeekdayRestriction;
    }

    /** Parse a five-field cron expression, refusing invalid syntax or out-of-range values. */
    static parse(expression: string): Cron {
        // split into the five whitespace-delimited fields
        const fields = expression.trim().split(/\s+/u);
        if (fields.length !== FIELD_COUNT) {
            throw new RangeError(`cron expression is invalid: expected five fields`);
        }
        const [
            minuteField = "",
            hourField = "",
            dayField = "",
            monthField = "",
            weekdayField = "",
        ] = fields;

        // parse each field within its calendar range
        const minutes = [...parseField(minuteField, 0, 59)].toSorted((left, right) => left - right);
        const hours = [...parseField(hourField, 0, 23)].toSorted((left, right) => left - right);
        const days = parseField(dayField, 1, 31);
        const months = parseField(monthField, 1, 12, MONTH_NAMES);
        const rawWeekdays = parseField(weekdayField, 0, 7, WEEKDAY_NAMES);
        const weekdays = new Set([...rawWeekdays].map((value) => (value === 7 ? 0 : value)));
        const hasDayRestriction = dayField !== "*";
        const hasWeekdayRestriction = weekdayField !== "*";

        // refuse impossible month and day-of-month combinations when weekday cannot match instead
        if (!hasWeekdayRestriction) {
            const hasCalendarMatch = [...months].some((month) => {
                const limit = MONTH_MAXIMUM_DAYS[month - 1] ?? 0;

                return [...days].some((day) => day <= limit);
            });
            if (!hasCalendarMatch) {
                throw new RangeError(
                    `cron expression '${expression}' has no matching calendar date`,
                );
            }
        }

        return new Cron(
            minutes,
            hours,
            days,
            months,
            weekdays,
            hasDayRestriction,
            hasWeekdayRestriction,
        );
    }

    /** Find the earliest matching instant strictly after a time in a time zone. */
    next(after: number, zone: TimeZone): number {
        // start from the wall date of the anchor instant, scanning forward day by day
        const startDay = PlainDate.epochDay(TimeZone.date(zone, after));
        const times = this.#dayTimes();
        for (let offset = 0; offset <= MAXIMUM_SCAN_DAYS; offset += 1) {
            const date = PlainDate.fromEpochDay(startDay + offset);
            if (!this.#matchesDate(date)) {
                continue;
            }
            for (const time of times) {
                const instant = TimeZone.instant(zone, date, time);
                if (instant > after) {
                    return instant;
                }
            }
        }

        // fail when no calendar date matches within a Gregorian era
        throw new RangeError("cron expression has no matching date");
    }

    /** Find the latest matching instant strictly before a time in a time zone. */
    previous(before: number, zone: TimeZone): number {
        // start from the wall date of the anchor instant, scanning backward day by day
        const startDay = PlainDate.epochDay(TimeZone.date(zone, before));
        const times = this.#dayTimes().toReversed();
        for (let offset = 0; offset <= MAXIMUM_SCAN_DAYS; offset += 1) {
            const date = PlainDate.fromEpochDay(startDay - offset);
            if (!this.#matchesDate(date)) {
                continue;
            }
            for (const time of times) {
                const instant = TimeZone.instant(zone, date, time);
                if (instant < before) {
                    return instant;
                }
            }
        }

        // fail when no calendar date matches within a Gregorian era
        throw new RangeError("cron expression has no matching date");
    }

    /** List the matching wall-clock times of a day in ascending order. */
    #dayTimes(): PlainTime[] {
        // combine each matching hour and minute into a wall-clock time
        const times: PlainTime[] = [];
        for (const hour of this.#hours) {
            for (const minute of this.#minutes) {
                times.push(PlainTime.of(hour * HOUR_MINUTES + minute));
            }
        }

        return times;
    }

    /** Report whether a calendar date matches the month, day-of-month and weekday fields. */
    #matchesDate(date: PlainDate): boolean {
        // check month, day-of-month and weekday against the parsed sets
        if (!this.#months.has(PlainDate.month(date))) {
            return false;
        }
        const matchesDay = this.#days.has(PlainDate.day(date));
        const matchesWeekday = this.#weekdays.has(PlainDate.dayOfWeek(date) % 7);

        // apply standard Vixie cron semantics: union when both day fields are restricted
        if (this.#hasDayRestriction && this.#hasWeekdayRestriction) {
            return matchesDay || matchesWeekday;
        }

        return matchesDay && matchesWeekday;
    }
}

/** Parse one cron field into its set of matching integers. */
function parseField(
    field: string,
    minimum: number,
    maximum: number,
    names?: Readonly<Record<string, number>>,
): Set<number> {
    // parse each comma-separated range or step segment
    const values = new Set<number>();
    const parts = field.split(",");
    for (const part of parts) {
        if (part.length === 0) {
            throw new RangeError(`cron field '${field}' is invalid`);
        }
        const [rangePart = "", stepPart, extra] = part.split("/");
        if (extra !== undefined) {
            throw new RangeError(`cron field '${field}' is invalid`);
        }
        const step = stepPart === undefined ? 1 : parsePositiveInteger(stepPart, field);

        // determine the inclusive start and end of this segment
        let start: number;
        let end: number;
        if (rangePart === "*") {
            start = minimum;
            end = maximum;
        } else if (rangePart.includes("-")) {
            const [left = "", right = "", more] = rangePart.split("-");
            if (more !== undefined) {
                throw new RangeError(`cron field '${field}' is invalid`);
            }
            start = parseValue(left, minimum, maximum, field, names);
            end = parseValue(right, minimum, maximum, field, names);
            if (start > end) {
                throw new RangeError(`cron field '${field}' has inverted range '${part}'`);
            }
        } else {
            start = parseValue(rangePart, minimum, maximum, field, names);
            end = stepPart === undefined ? start : maximum;
        }

        // populate each stepped value in the segment
        for (let value = start; value <= end; value += step) {
            values.add(value);
        }
    }

    return values;
}

/** Parse a positive step integer for a cron field. */
function parsePositiveInteger(text: string, field: string): number {
    if (!/^\d+$/u.test(text)) {
        throw new RangeError(`cron field '${field}' has invalid step '${text}'`);
    }
    const parsed = Number.parseInt(text, 10);
    if (parsed <= 0) {
        throw new RangeError(`cron field '${field}' has non-positive step '${text}'`);
    }

    return parsed;
}

/** Parse a single cron value token, accepting optional case-insensitive names. */
function parseValue(
    token: string,
    minimum: number,
    maximum: number,
    field: string,
    names?: Readonly<Record<string, number>>,
): number {
    // look up named months or weekdays first
    const named = names?.[token.toUpperCase()];
    if (named !== undefined) {
        return named;
    }

    // parse an integer within bounds
    if (!/^\d+$/u.test(token)) {
        throw new RangeError(`cron field '${field}' has invalid value '${token}'`);
    }
    const parsed = Number.parseInt(token, 10);
    if (parsed < minimum || parsed > maximum) {
        throw new RangeError(`cron field '${field}' value '${token}' is out of range`);
    }

    return parsed;
}
