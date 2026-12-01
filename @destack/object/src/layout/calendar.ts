import { type JsonObject, PlainDate, schema, TimeZone } from "@destack/schema";
import type { TimeScale } from "@destack/schema";

/** One day of a calendar in a time zone and the objects placed on it. */
export interface CalendarDay {
    /** The day's date in its time zone. */
    readonly date: PlainDate;
    /** The objects whose time falls on the day. */
    readonly rows: readonly JsonObject[];
}

/** Objects on the days of a time field. */
const calendarLayout = schema.object({
    /** The kind. */
    kind: schema.literal("calendar"),
    /** The time field placing the objects. */
    by: schema.string().min(1),
});
/** Objects on the days of a time field. */
export type CalendarLayout = schema.Infer<typeof calendarLayout>;

/** Objects on the days of a time field. */
export const CalendarLayout = Object.assign(calendarLayout, {
    /** List a window's days in a time zone, each with its objects. */
    days(
        layout: CalendarLayout,
        rows: readonly JsonObject[],
        timeZone: TimeZone,
        window?: TimeScale,
    ): CalendarDay[] {
        // group the objects by their date in the time zone
        const placed = new Map<PlainDate, JsonObject[]>();
        for (const row of rows) {
            const time = row[layout.by];
            if (typeof time === "number") {
                const date = TimeZone.date(timeZone, time);
                const listed = placed.get(date) ?? [];
                listed.push(row);
                placed.set(date, listed);
            }
        }

        // span the window's dates, else the objects' first to last date
        const sorted = [...placed.keys()].toSorted();
        const first = window === undefined ? sorted.at(0) : TimeZone.date(timeZone, window.start);
        const last = window === undefined ? sorted.at(-1) : TimeZone.date(timeZone, window.end - 1);
        if (first === undefined || last === undefined) {
            return [];
        }

        // list each date with its objects
        const days: CalendarDay[] = [];
        for (let index = PlainDate.epochDay(first); index <= PlainDate.epochDay(last); index += 1) {
            const date = PlainDate.fromEpochDay(index);
            days.push({ date, rows: placed.get(date) ?? [] });
        }

        return days;
    },

    /** Read the window of the month a moment falls in, in a time zone. */
    month(now: number, timeZone: TimeZone): TimeScale {
        // take the month's first date and the next month's
        const first = PlainDate.with(TimeZone.date(timeZone, now), { day: 1 });
        const after = PlainDate.add(first, { months: 1 });

        return {
            start: TimeZone.instant(timeZone, first, "00:00"),
            end: TimeZone.instant(timeZone, after, "00:00"),
        };
    },

    /** Extend a list query to read the objects within a window. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        layout: CalendarLayout,
        query: Query,
        window?: TimeScale,
    ): Query {
        // read every object without a window
        if (window === undefined) {
            return query;
        }

        const within = { [layout.by]: { gte: window.start, lt: window.end } };

        return {
            ...query,
            where: query.where === undefined ? within : { AND: [query.where, within] },
        };
    },
});
