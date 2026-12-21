import * as schema from "../validate/index.ts";
import { PlainDate, PlainTime } from "./plain.ts";
import countries from "./countries.json" with { type: "json" };

/** The longest IANA time zone name accepted, beyond the longest in the database. */
const TIME_ZONE_LENGTH = 64;

/** The minutes in an hour. */
const HOUR_MINUTES = 60;

/** The milliseconds in a minute. */
const MINUTE_MILLISECONDS = 60_000;

/** The milliseconds in a day of UTC. */
const DAY_MILLISECONDS = 86_400_000;

/** The UTC days whose offsets a zone remembers, about eleven years of days at 8 bytes each. */
const ZONE_DAYS = 4096;

/** The ISO 3166 country of each time zone, from IANA's zone.tab of tzdata 2026f. */
const COUNTRIES: ReadonlyMap<string, string> = new Map(Object.entries(countries));

/** The date formatters by time zone, since each takes tens of microseconds to build. */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The offset of each UTC day by zone, a day with a change of offset in it left out. */
const dayOffsets = new Map<string, Map<number, number | undefined>>();

/** The schema of an IANA time zone name. */
const timeZoneSchema = schema
    .string()
    .max(TIME_ZONE_LENGTH)
    .regex(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/u)
    .meta({ id: "schema.timeZone", title: "Time zone" });
/** An IANA time zone name. */
export type TimeZone = schema.Infer<typeof timeZoneSchema>;

/** An IANA time zone name, such as Europe/Zurich. */
export const TimeZone = Object.assign(timeZoneSchema, {
    /** Coordinated Universal Time, the time zone of instants without a reader. */
    utc: "UTC" satisfies TimeZone,

    /** Read the ISO 3166 country of a time zone, absent for zones such as UTC. */
    country(zone: TimeZone): string | undefined {
        return COUNTRIES.get(zone);
    },

    /** Require a time zone this runtime knows, its aliases included. */
    require(zone: TimeZone): void {
        formatter(zone);
    },

    /** Report whether this runtime knows a time zone, its aliases included. */
    isKnown(zone: TimeZone): boolean {
        try {
            formatter(zone);

            return true;
        } catch (error) {
            if (!(error instanceof RangeError)) {
                throw error;
            }

            return false;
        }
    },

    /** Read the date an instant falls on in a time zone. */
    date(zone: TimeZone, at: number): PlainDate {
        const wall = at + offset(zone, at);

        return PlainDate.fromEpochDay(Math.floor(wall / DAY_MILLISECONDS));
    },

    /** Read the time of day an instant falls on in a time zone, to the minute. */
    time(zone: TimeZone, at: number): PlainTime {
        // read the wall clock's milliseconds into its day, as whole minutes
        const wall = at + offset(zone, at);
        const into = ((wall % DAY_MILLISECONDS) + DAY_MILLISECONDS) % DAY_MILLISECONDS;

        return PlainTime.of(Math.floor(into / MINUTE_MILLISECONDS));
    },

    /** Read the instant of a date's time of day in a time zone, moving a time in a gap past it. */
    instant(zone: TimeZone, date: PlainDate, time: PlainTime): number {
        // correct the wall time by its offset twice, across offset changes
        const wall = utc(date, PlainTime.minutes(time));
        const guess = wall - offset(zone, wall);

        return wall - offset(zone, guess);
    },

    /** Read the offset of a time zone from UTC at an instant, in milliseconds. */
    offset(zone: TimeZone, at: number): number {
        return offset(zone, at);
    },

    /** Read the next instant one of some times of day occurs in a time zone. */
    next(zone: TimeZone, times: readonly PlainTime[], now: number): number {
        // try each time today and tomorrow
        const today = TimeZone.date(zone, now);
        const candidates = [0, 1].flatMap((days) =>
            times.map((time) => TimeZone.instant(zone, PlainDate.add(today, { days }), time)),
        );
        const next = Math.min(...candidates.filter((candidate) => candidate > now));
        if (!Number.isFinite(next)) {
            throw new TypeError("next time of day needs at least one time");
        }

        return next;
    },
});

/** Read the offset of a time zone from UTC at an instant, a day's at once where it has one. */
function offset(zone: TimeZone, at: number): number {
    // take UTC's offset, which is zero at every instant
    if (zone === "UTC") {
        return 0;
    }

    // read the day's offset, from its two midnights once, which agree on a day without a change
    const days = dayOffsets.get(zone) ?? new Map<number, number | undefined>();
    const day = Math.floor(at / DAY_MILLISECONDS);
    if (!days.has(day)) {
        const start = offsetAt(zone, day * DAY_MILLISECONDS);
        const end = offsetAt(zone, (day + 1) * DAY_MILLISECONDS - 1);
        if (days.size >= ZONE_DAYS) {
            days.clear();
        }
        days.set(day, start === end ? start : undefined);
        dayOffsets.set(zone, days);
    }

    // take the day's offset, else read the instant's own on a day the offset changes
    return days.get(day) ?? offsetAt(zone, at);
}

/** Read the offset of a time zone from UTC at an instant from its formatted wall time. */
function offsetAt(zone: TimeZone, at: number): number {
    // read the local wall time as UTC
    const parts = formatter(zone).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) => readPart(parts, type);
    const date = PlainDate.of(part("year"), part("month"), part("day"));
    const wall = utc(date, part("hour") * HOUR_MINUTES + part("minute"));
    const minute = Math.floor(at / MINUTE_MILLISECONDS) * MINUTE_MILLISECONDS;

    return wall - minute;
}

/** Read a date's wall time, under a day of minutes, as a UTC instant. */
function utc(date: PlainDate, minutes: number): number {
    return PlainDate.epochDay(date) * DAY_MILLISECONDS + minutes * MINUTE_MILLISECONDS;
}

/** Read the formatter of a time zone, refusing an unknown zone. */
function formatter(zone: TimeZone): Intl.DateTimeFormat {
    let known = formatters.get(zone);
    if (known === undefined) {
        known = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            hourCycle: "h23",
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "numeric",
            minute: "numeric",
        });
        formatters.set(zone, known);
    }

    return known;
}

/** Read a numeric part a formatter wrote. */
function readPart(
    parts: readonly Intl.DateTimeFormatPart[],
    type: Intl.DateTimeFormatPartTypes,
): number {
    const part = parts.find((entry) => entry.type === type);
    if (part === undefined) {
        throw new TypeError(`formatted date has no ${type}`);
    }

    return Number(part.value);
}
