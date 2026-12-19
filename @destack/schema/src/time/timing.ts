import { CronExpressionParser } from "cron-parser";
import * as schema from "../validate/index.ts";
import { Instant } from "./instant.ts";
import { PlainDate, PlainTime } from "./plain.ts";
import { Recurrence, RecurrenceRule, type RecurrenceFrequency } from "./recurrence.ts";
import { type Week } from "./week.ts";
import { TimeZone } from "./zone.ts";

/** The shortest interval between a timing's occurrences: a minute, as cron's own resolution. */
export const MINIMUM_INTERVAL_MILLISECONDS = 60_000;

/** A day in milliseconds, the unit of a calendar timing's gaps. */
const DAY = 86_400_000;

/** The last minute of a day, where a day's repeats end by default. */
const LAST_MINUTE = 23 * 60 + 59;

/** The week calendar rules count weeks in: Monday first, RFC 5545's default WKST. */
const RULE_WEEK: Week = { firstDay: 1, weekend: [6, 7], minimalDays: 4 };

/** The most days one period of each frequency spans: a leap year's for a year. */
const PERIOD_DAYS: Readonly<Record<RecurrenceFrequency, number>> = {
    daily: 1,
    weekly: 7,
    monthly: 31,
    yearly: 366,
};

/** A cron timing. */
const CRON = schema.object({
    /** A cron schedule. */
    timing: schema.literal("cron"),
    /** A five-field cron expression. */
    cron: schema.string().regex(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/u),
    /** The IANA time zone. */
    timezone: TimeZone,
    /** The earliest occurrence time, in UTC epoch milliseconds. */
    startsAt: Instant.exactOptional(),
    /** The exclusive end time, in UTC epoch milliseconds. */
    endsAt: Instant.exactOptional(),
});

/** A repeating interval timing. */
const INTERVAL = schema.object({
    /** A repeating interval schedule. */
    timing: schema.literal("interval"),
    /** The interval, in milliseconds, a minute at least. */
    interval: schema.number().int().min(MINIMUM_INTERVAL_MILLISECONDS),
    /** The first occurrence time, in UTC epoch milliseconds. */
    startsAt: Instant,
    /** The exclusive end time, in UTC epoch milliseconds. */
    endsAt: Instant.exactOptional(),
});

/** A one-off timing. */
const ONCE = schema.object({
    /** A one-off schedule. */
    timing: schema.literal("once"),
    /** The occurrence time, in UTC epoch milliseconds. */
    startsAt: Instant,
});

/** A calendar timing: a rule's days, at one time of day or every so often within it. */
const CALENDAR = schema.object({
    /** A calendar schedule. */
    timing: schema.literal("calendar"),
    /** The rule the days repeat by. */
    rule: RecurrenceRule,
    /** The first day, which the rule counts from. */
    startsOn: PlainDate,
    /** The time of day each day's first occurrence falls at. */
    at: PlainTime,
    /** The minutes between a day's occurrences, absent for one a day. */
    every: schema.number().int().min(1).exactOptional(),
    /** The latest time of day an occurrence falls at, the day's last minute by default. */
    lastAt: PlainTime.exactOptional(),
    /** The IANA time zone. */
    timezone: TimeZone,
});

/** The shape of a timing. */
const timingSchema = schema
    .union([CRON, INTERVAL, ONCE, CALENDAR])
    .meta({ id: "schema.timing", title: "Timing" });

/** When something's occurrences fall. */
export type Timing = schema.Infer<typeof timingSchema>;

/** When something's occurrences fall: by cron, an interval, once, or a calendar rule. */
export const Timing = Object.assign(timingSchema, {
    /** Require a timing's calendar and time zone to exist, and its range to end after it starts. */
    require(timing: Timing): void {
        // refuse a time zone or cron calendar the runtime refuses
        try {
            if (timing.timing === "cron" || timing.timing === "calendar") {
                TimeZone.require(timing.timezone);
            }
            if (timing.timing === "cron") {
                CronExpressionParser.parse(timing.cron, { tz: timing.timezone });
            }
        } catch (error) {
            throw new RangeError("timing is invalid: its calendar and time zone must be known", {
                cause: error,
            });
        }

        // refuse a day whose last time comes before its first
        if (
            timing.timing === "calendar" &&
            timing.lastAt !== undefined &&
            PlainTime.minutes(timing.lastAt) < PlainTime.minutes(timing.at)
        ) {
            throw new RangeError("timing is invalid: its last time must not come before its first");
        }

        // refuse an empty range
        if (
            (timing.timing === "cron" || timing.timing === "interval") &&
            timing.endsAt !== undefined &&
            timing.startsAt !== undefined &&
            timing.endsAt <= timing.startsAt
        ) {
            throw new RangeError("timing is invalid: it must end after its first occurrence");
        }
    },

    /** List the latest occurrences after one time and up to another, at most a limit. */
    recent(
        timing: Timing,
        after: number,
        until: number,
        limit: number,
    ): { readonly due: number[]; readonly earlier: number | "many" } {
        // count fixed intervals within the end
        if (timing.timing === "interval") {
            const end = timing.endsAt === undefined ? until : Math.min(until, timing.endsAt - 1);
            const first = Math.max(0, Math.floor((after - timing.startsAt) / timing.interval) + 1);
            const last = Math.floor((end - timing.startsAt) / timing.interval);
            const retained = Math.max(first, last - limit + 1);
            const due = Array.from(
                { length: Math.max(0, last - retained + 1) },
                (_, index) => timing.startsAt + (retained + index) * timing.interval,
            );

            return { due, earlier: Math.max(0, retained - first) };
        }
        // occur once
        else if (timing.timing === "once") {
            const isDue = timing.startsAt > after && timing.startsAt <= until;

            return { due: isDue ? [timing.startsAt] : [], earlier: 0 };
        }
        // list the rule's days within the range
        else if (timing.timing === "calendar") {
            const occurrences = occurrencesOf(timing, after, until);
            const due = occurrences.slice(-limit);

            return { due, earlier: occurrences.length - due.length };
        }

        // walk the cron calendar back from the end within its bounds
        const end = timing.endsAt === undefined ? until : Math.min(until, timing.endsAt - 1);
        const start = timing.startsAt === undefined ? after : Math.max(after, timing.startsAt - 1);
        const calendar = CronExpressionParser.parse(timing.cron, {
            currentDate: end + 1,
            tz: timing.timezone,
        });
        const walked: number[] = [];
        while (walked.length <= limit) {
            const previous = calendar.prev().getTime();
            if (previous <= start) {
                break;
            }
            walked.push(previous);
        }
        const isMore = walked.length > limit;

        return { due: walked.slice(0, limit).toReversed(), earlier: isMore ? "many" : 0 };
    },

    /** List the next occurrences after a time, at most a limit, fewer once the timing ends. */
    next(timing: Timing, after: number, limit: number): number[] {
        // walk a calendar rule's days, within two of its longest gaps per occurrence
        if (timing.timing === "calendar") {
            const { interval = 1, frequency } = timing.rule;
            const gap = 2 * interval * PERIOD_DAYS[frequency] * DAY;

            return occurrencesOf(timing, after, after + limit * gap, limit);
        }

        // step from each occurrence to the one after it
        const times: number[] = [];
        let at = Timing.following(timing, after);
        while (at !== undefined && times.length < limit) {
            times.push(at);
            at = Timing.following(timing, at);
        }

        return times;
    },

    /** Find the next occurrence after a time, absent once none follows. */
    following(timing: Timing, after: number): number | undefined {
        // step to the next interval within the end
        if (timing.timing === "interval") {
            const index = Math.max(0, Math.floor((after - timing.startsAt) / timing.interval) + 1);
            const next = timing.startsAt + index * timing.interval;

            return timing.endsAt !== undefined && next >= timing.endsAt ? undefined : next;
        }
        // occur once
        else if (timing.timing === "once") {
            return timing.startsAt > after ? timing.startsAt : undefined;
        }
        // take the rule's first time after the time
        else if (timing.timing === "calendar") {
            return Timing.next(timing, after, 1)[0];
        }

        // follow the cron calendar within its bounds
        const start = timing.startsAt === undefined ? after : Math.max(after, timing.startsAt - 1);
        const next = CronExpressionParser.parse(timing.cron, {
            currentDate: start,
            tz: timing.timezone,
        })
            .next()
            .getTime();

        return timing.endsAt !== undefined && next >= timing.endsAt ? undefined : next;
    },
});

/** List a calendar timing's first occurrences after one time and up to another, at most a limit. */
function occurrencesOf(
    timing: Extract<Timing, { readonly timing: "calendar" }>,
    after: number,
    until: number,
    limit = Number.POSITIVE_INFINITY,
): number[] {
    // list the times of one day: its first, then every so often up to its last
    const { rule, startsOn, at, every, lastAt, timezone } = timing;
    const first = PlainTime.minutes(at);
    const last =
        every === undefined ? first : PlainTime.minutes(lastAt ?? PlainTime.of(LAST_MINUTE));
    const count = every === undefined ? 1 : Math.floor((last - first) / every) + 1;
    const clock = Array.from({ length: count }, (_, index) =>
        PlainTime.of(first + index * (every ?? 0)),
    );

    // list the rule's days the range touches
    const from = TimeZone.date(timezone, after);
    const to = TimeZone.date(timezone, until);
    const days = Recurrence.dates([rule], startsOn, from, to, RULE_WEEK);

    // take each day's times within the range in order, stopping at the limit
    const times: number[] = [];
    for (const day of days) {
        for (const time of clock) {
            if (times.length >= limit) {
                return times;
            }
            const instant = TimeZone.instant(timezone, day, time);
            if (instant > after && instant <= until) {
                times.push(instant);
            }
        }
    }

    return times;
}
