import * as schema from "../validate/index.ts";

/** The minutes in an hour. */
const HOUR_MINUTES = 60;

/** The minutes in a day of the wall clock. */
const DAY_MINUTES = 24 * HOUR_MINUTES;

/** The days of a week. */
export const WEEK_DAYS = 7;

/** The months of a year. */
const YEAR_MONTHS = 12;

/** The days of 400 Gregorian years, after which the calendar repeats: 400 × 365 + 97 leap days. */
const ERA_DAYS = 146_097;

/** The years of a Gregorian era. */
const ERA_YEARS = 400;

/** The days from 0000-03-01, where the first era starts, to 1970-01-01. */
const EPOCH_SHIFT = 719_468;

/** The days of a common year. */
const YEAR_DAYS = 365;

/** The days of four common years, after which a March-first year has its leap day. */
const LEAP_CYCLE_DAYS = 4 * YEAR_DAYS;

/** The days of a century whose last year is no leap year: 100 × 365 + 24 leap days. */
const CENTURY_DAYS = 100 * YEAR_DAYS + 24;

/** The months from March whose lengths repeat 31, 30, 31, 30, 31. */
const MONTH_RUN = 5;

/** The days of those months, which Hinnant's month formula spreads over them. */
const MONTH_RUN_DAYS = 153;

/** The latest year a date writes in four digits. */
const LAST_YEAR = 9999;

/** The days of each month of a common year, January first. */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** The weekday of Thursday, the day that sets the year of an ISO 8601 week. */
const THURSDAY = 4;

/** A valid date written YYYY-MM-DD. */
const DATE_TEXT =
    /^(?:\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|1\d|2[0-8]))|(?:\d{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)$/u;

/** A valid day of a year written MM-DD, the leap day among them. */
const MONTH_DAY_TEXT =
    /^(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|[12]\d))$/u;

/** A weekday as ISO 8601 numbers it, Monday 1 through Sunday 7. */
export const Weekday = schema.number().int().min(1).max(7);
/** A weekday, Monday 1 through Sunday 7. */
export type Weekday = schema.Infer<typeof Weekday>;

/** A move of a date in calendar units. */
export const Period = schema.object({
    /** Years. */
    years: schema.number().int().exactOptional(),
    /** Months. */
    months: schema.number().int().exactOptional(),
    /** Weeks of seven days. */
    weeks: schema.number().int().exactOptional(),
    /** Days. */
    days: schema.number().int().exactOptional(),
});
/** A move of a date in calendar units. */
export type Period = Readonly<schema.Infer<typeof Period>>;

/** The schema of a calendar date. */
const plainDateSchema = schema
    .string()
    .regex(DATE_TEXT, { error: "must be a calendar date such as 2026-12-31" });
/** A calendar date without a time zone, written YYYY-MM-DD. */
export type PlainDate = schema.Infer<typeof plainDateSchema>;

/** A calendar date without a time zone, written YYYY-MM-DD. */
export const PlainDate = Object.assign(plainDateSchema, {
    /** Write the date of a year, a month and a day, refusing a day the calendar lacks. */
    of(year: number, month: number, day: number): PlainDate {
        // refuse a year outside four digits, a month outside the year, and a day outside the month
        const text = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
        const isYear = Number.isInteger(year) && year >= 0 && year <= LAST_YEAR;
        const isMonth = Number.isInteger(month) && month >= 1 && month <= YEAR_MONTHS;
        const isDay =
            isYear && isMonth && Number.isInteger(day) && day >= 1 && day <= daysIn(year, month);
        if (!isDay) {
            throw new RangeError(`not a date: '${text}'`);
        }

        return text;
    },

    /** Read a date's days since 1970-01-01, negative before it. */
    epochDay(date: PlainDate): number {
        return epochDayOf(PlainDate.year(date), PlainDate.month(date), PlainDate.day(date));
    },

    /** Write the date some days after 1970-01-01, before it for negative days. */
    fromEpochDay(days: number): PlainDate {
        // shift the day count to eras starting in March, so a leap day ends each year
        const shifted = days + EPOCH_SHIFT;
        const era = Math.floor(shifted / ERA_DAYS);
        const ofEra = shifted - era * ERA_DAYS;

        // read the year of the era, then the day and month of the year
        const leapDays =
            Math.floor(ofEra / LEAP_CYCLE_DAYS) -
            Math.floor(ofEra / CENTURY_DAYS) +
            Math.floor(ofEra / (ERA_DAYS - 1));
        const yearOfEra = Math.floor((ofEra - leapDays) / YEAR_DAYS);
        const ofYear = ofEra - yearStartOf(yearOfEra);
        const shiftedMonth = Math.floor((MONTH_RUN * ofYear + 2) / MONTH_RUN_DAYS);
        const day = ofYear - monthStartOf(shiftedMonth) + 1;

        // turn the March-first month and year back to January-first ones
        const month = shiftedMonth < 10 ? shiftedMonth + 3 : shiftedMonth - 9;
        const year = yearOfEra + era * ERA_YEARS + (month <= 2 ? 1 : 0);

        return PlainDate.of(year, month, day);
    },

    /** Read a date's year. */
    year(date: PlainDate): number {
        return Number(date.slice(0, 4));
    },

    /** Read a date's month, January 1. */
    month(date: PlainDate): number {
        return Number(date.slice(5, 7));
    },

    /** Read a date's day of the month. */
    day(date: PlainDate): number {
        return Number(date.slice(8, 10));
    },

    /** Move a date by a period, months before days. */
    add(date: PlainDate, period: Period): PlainDate {
        // move by whole months and clamp the day to the month
        const { years = 0, months = 0, weeks = 0, days = 0 } = period;
        const index =
            (PlainDate.year(date) + years) * YEAR_MONTHS + (PlainDate.month(date) - 1) + months;
        const year = Math.floor(index / YEAR_MONTHS);
        const month = (((index % YEAR_MONTHS) + YEAR_MONTHS) % YEAR_MONTHS) + 1;
        const day = Math.min(PlainDate.day(date), daysIn(year, month));

        // then move by days
        const moved = epochDayOf(year, month, day) + weeks * WEEK_DAYS + days;

        return PlainDate.fromEpochDay(moved);
    },

    /** Replace fields of a date and clamp the day to the month. */
    with(
        date: PlainDate,
        fields: { readonly year?: number; readonly month?: number; readonly day?: number },
    ): PlainDate {
        // default each field to the date's
        const year = fields.year ?? PlainDate.year(date);
        const month = fields.month ?? PlainDate.month(date);
        const day = fields.day ?? PlainDate.day(date);

        return PlainDate.of(year, month, Math.min(day, daysIn(year, month)));
    },

    /** Count the days from one date to another. */
    daysUntil(from: PlainDate, to: PlainDate): number {
        return PlainDate.epochDay(to) - PlainDate.epochDay(from);
    },

    /** Order two dates: negative when the left comes first, zero when they are the same day. */
    compare(left: PlainDate, right: PlainDate): number {
        return left === right ? 0 : left < right ? -1 : 1;
    },

    /** Report whether two dates are the same day. */
    equals(left: PlainDate | undefined, right: PlainDate | undefined): boolean {
        return left !== undefined && left === right;
    },

    /** Clamp a date between an earliest and a latest date. */
    clamp(
        date: PlainDate,
        earliest: PlainDate | undefined,
        latest: PlainDate | undefined,
    ): PlainDate {
        if (earliest !== undefined && date < earliest) {
            return earliest;
        }

        return latest !== undefined && date > latest ? latest : date;
    },

    /** Read the weekday of a date, Monday 1 through Sunday 7. */
    dayOfWeek(date: PlainDate): Weekday {
        // count from 1970-01-01, a Thursday
        const days = PlainDate.epochDay(date) + THURSDAY - 1;

        return (((days % WEEK_DAYS) + WEEK_DAYS) % WEEK_DAYS) + 1;
    },

    /** Read the days of a date's month. */
    daysInMonth(date: PlainDate): number {
        return daysIn(PlainDate.year(date), PlainDate.month(date));
    },

    /** Read the ISO 8601 week number of a date. */
    weekOfYear(date: PlainDate): number {
        // count the weeks to the Thursday of the date's week
        const thursday = PlainDate.add(date, { days: THURSDAY - PlainDate.dayOfWeek(date) });
        const days = PlainDate.daysUntil(PlainDate.of(PlainDate.year(thursday), 1, 1), thursday);

        return Math.floor(days / WEEK_DAYS) + 1;
    },
});

/** A day that returns each year, written MM-DD, as Temporal's PlainMonthDay. */
export const PlainMonthDay = Object.assign(
    schema
        .string()
        .regex(MONTH_DAY_TEXT, { error: "must be a day of the year such as 12-31" })
        .meta({ id: "schema.plainMonthDay", title: "Day of the year" }),
    {
        /** Read the day of a date. */
        of(date: PlainDate): string {
            return date.slice(5);
        },

        /** Write the date of the day in a year, 28 February for a leap day the year lacks. */
        in(day: PlainMonthDay, year: number): PlainDate {
            const month = Number(day.slice(0, 2));

            return PlainDate.of(year, month, Math.min(Number(day.slice(3)), daysIn(year, month)));
        },
    },
);
/** A day that returns each year, written MM-DD. */
export type PlainMonthDay = schema.Infer<typeof PlainMonthDay>;

/** A date whose year may be unknown, such as a birthday, after JSContact's PartialDate. */
export const PartialDate = schema
    .union([PlainDate, PlainMonthDay])
    .meta({ id: "schema.partialDate", title: "Date with or without a year" });
/** A date written YYYY-MM-DD, or MM-DD without its year. */
export type PartialDate = schema.Infer<typeof PartialDate>;

/** A time of day written HH:MM on a 24-hour clock, as Temporal's PlainTime without seconds. */
export const PlainTime = Object.assign(
    schema
        .string()
        .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, { error: "must be a time such as 09:30" })
        .meta({ id: "schema.plainTime", title: "Time" }),
    {
        /** Read the minutes since midnight of a time of day. */
        minutes(time: PlainTime): number {
            const hours = Number(time.slice(0, 2));
            const minutes = Number(time.slice(3, 5));

            return hours * HOUR_MINUTES + minutes;
        },

        /** Write the time of day some minutes after midnight, within one day. */
        of(minutes: number): string {
            // refuse minutes outside the day
            if (!Number.isInteger(minutes) || minutes < 0 || minutes >= DAY_MINUTES) {
                throw new RangeError(
                    `time of day is invalid: '${String(minutes)}' minutes after midnight`,
                );
            }
            const hours = String(Math.floor(minutes / HOUR_MINUTES)).padStart(2, "0");
            const rest = String(minutes % HOUR_MINUTES).padStart(2, "0");

            return `${hours}:${rest}`;
        },
    },
);
/** A time of day, written HH:MM. */
export type PlainTime = schema.Infer<typeof PlainTime>;

/** Read the days since 1970-01-01 of a year, a month and a day, as Hinnant's days_from_civil. */
function epochDayOf(year: number, month: number, day: number): number {
    // count years from March, so a leap day ends each year, in eras of 400 years
    const shiftedYear = month <= 2 ? year - 1 : year;
    const era = Math.floor(shiftedYear / ERA_YEARS);
    const yearOfEra = shiftedYear - era * ERA_YEARS;

    // read the day of the March-first year, then of the era
    const shiftedMonth = month > 2 ? month - 3 : month + 9;
    const ofYear = monthStartOf(shiftedMonth) + day - 1;
    const ofEra = yearStartOf(yearOfEra) + ofYear;

    return era * ERA_DAYS + ofEra - EPOCH_SHIFT;
}

/** Read the day of an era a March-first year of it starts on, counting its leap days before. */
function yearStartOf(yearOfEra: number): number {
    return yearOfEra * YEAR_DAYS + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100);
}

/** Read the day of a March-first year a month of it starts on, March 0. */
function monthStartOf(shiftedMonth: number): number {
    return Math.floor((MONTH_RUN_DAYS * shiftedMonth + 2) / MONTH_RUN);
}

/** Read the days of a month of a year. */
function daysIn(year: number, month: number): number {
    // add February's leap day every fourth year, except in centuries not divisible by 400
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % ERA_YEARS === 0;
    const days = MONTH_DAYS[month - 1];
    if (days === undefined) {
        throw new RangeError(`month is invalid: '${String(month)}'`);
    }

    return month === 2 && isLeap ? days + 1 : days;
}

/** Write a number with leading zeros to a width. */
function pad(value: number, width: number): string {
    return String(value).padStart(width, "0");
}
