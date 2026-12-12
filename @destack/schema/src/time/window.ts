import * as schema from "../validate/index.ts";
import { PlainDate, PlainTime, Weekday } from "./plain.ts";
import { TimeZone } from "./zone.ts";

/** The schema of a recurring span of local time on some weekdays. */
const windowSchema = schema
    .object({
        /** The weekdays it starts on. */
        days: schema.array(Weekday).min(1).max(7),
        /** The time it starts. */
        from: PlainTime,
        /** The time it ends, the next day when not after the start. */
        to: PlainTime,
    })
    .meta({ id: "schema.window", title: "Hours" });
/** A recurring span of local time on some weekdays. */
export type Window = schema.Infer<typeof windowSchema>;

/** A recurring span of local time on some weekdays. */
export const Window = Object.assign(windowSchema, {
    /** Read when the windows containing now end in a time zone, absent outside them. */
    end(timeZone: TimeZone, windows: readonly Window[], now: number): number | undefined {
        // check windows starting yesterday and today
        const today = TimeZone.date(timeZone, now);
        const ends: number[] = [];
        for (const offset of [-1, 0]) {
            const date = PlainDate.add(today, { days: offset });
            for (const window of windows) {
                // skip windows not starting on the date's weekday
                if (!window.days.includes(PlainDate.dayOfWeek(date))) {
                    continue;
                }

                // take the end of a window around now, the next day for an overnight one
                const isOvernight = PlainTime.minutes(window.to) <= PlainTime.minutes(window.from);
                const start = TimeZone.instant(timeZone, date, window.from);
                const stop = TimeZone.instant(
                    timeZone,
                    PlainDate.add(date, { days: isOvernight ? 1 : 0 }),
                    window.to,
                );
                if (start <= now && now < stop) {
                    ends.push(stop);
                }
            }
        }

        return ends.length === 0 ? undefined : Math.max(...ends);
    },
});
