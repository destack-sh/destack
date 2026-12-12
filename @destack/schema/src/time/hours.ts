import * as schema from "../validate/index.ts";
import { PlainDate, PlainTime, Weekday } from "./plain.ts";
import { TimeZone } from "./zone.ts";

/** The schema of a recurring span of local time on some weekdays. */
const hoursSchema = schema
    .object({
        /** The weekdays it starts on. */
        days: schema.array(Weekday).min(1).max(7),
        /** The time it starts. */
        from: PlainTime,
        /** The time it ends, the next day when not after the start. */
        to: PlainTime,
    })
    .meta({ id: "schema.hours", title: "Hours" });
/** A recurring span of local time on some weekdays. */
export type Hours = schema.Infer<typeof hoursSchema>;

/** A recurring span of local time on some weekdays. */
export const Hours = Object.assign(hoursSchema, {
    /** Read when the hours containing now end in a time zone, absent outside them. */
    end(timeZone: TimeZone, hours: readonly Hours[], now: number): number | undefined {
        // check hours starting yesterday and today
        const today = TimeZone.date(timeZone, now);
        const ends: number[] = [];
        for (const offset of [-1, 0]) {
            const date = PlainDate.add(today, { days: offset });
            for (const each of hours) {
                // skip hours not starting on the date's weekday
                if (!each.days.includes(PlainDate.dayOfWeek(date))) {
                    continue;
                }

                // take the end of hours around now, on the next day for overnight hours
                const isOvernight = PlainTime.minutes(each.to) <= PlainTime.minutes(each.from);
                const start = TimeZone.instant(timeZone, date, each.from);
                const stop = TimeZone.instant(
                    timeZone,
                    PlainDate.add(date, { days: isOvernight ? 1 : 0 }),
                    each.to,
                );
                if (start <= now && now < stop) {
                    ends.push(stop);
                }
            }
        }

        return ends.length === 0 ? undefined : Math.max(...ends);
    },
});
