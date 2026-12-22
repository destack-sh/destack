import {
    type JsonObject,
    type JsonValue,
    PlainDate,
    present,
    schema,
    TimeZone,
} from "@destack/schema";
import type { TimeScale } from "@destack/schema";
import type { Moment } from "@destack/db";
import type { ObjectType } from "../object/object.ts";
import type { Timed } from "../trait/timed.ts";

/** One day of a calendar in a time zone and the objects placed on it. */
export interface CalendarDay {
    /** The day's date in its time zone. */
    readonly date: PlainDate;
    /** The objects whose time or period falls on the day. */
    readonly rows: readonly JsonObject[];
}

/** Objects on the days of a time or date field. */
const calendarDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("calendar"),
    /** The time or date field placing the objects. */
    by: schema.string().min(1),
});
/** Objects on the days of a time or date field. */
export type ObjectCalendarDisplay = schema.Infer<typeof calendarDisplay>;

/** Objects on the days of a time or date field. */
export const ObjectCalendarDisplay = Object.assign(calendarDisplay, {
    /** Read the times of a type whose objects start at the display's field. */
    timed(display: ObjectCalendarDisplay, type: ObjectType): Timed | undefined {
        const { timed } = type;

        return timed?.property === display.by ? timed : undefined;
    },

    /** List a window's days in a time zone, each with the objects falling on it. */
    days(
        display: ObjectCalendarDisplay,
        rows: readonly JsonObject[],
        type: ObjectType,
        moment: Moment,
        window?: TimeScale,
    ): CalendarDay[] {
        // span the window, else the periods or the dates of the objects
        const { timeZone } = moment;
        const timed = ObjectCalendarDisplay.timed(display, type);
        const dates = rows.map((row) => dateOf(row[display.by], timeZone));
        const sorted = dates.filter((date) => date !== undefined).toSorted();
        const spanned = window ?? timed?.axis(rows, moment)?.window;
        const first = spanned === undefined ? sorted.at(0) : TimeZone.date(timeZone, spanned.start);
        const last =
            spanned === undefined ? sorted.at(-1) : TimeZone.date(timeZone, spanned.end - 1);
        if (first === undefined || last === undefined) {
            return [];
        }

        // place each object on every date it takes place, or on the date of its value
        const placed = new Map<PlainDate, JsonObject[]>();
        for (const [index, row] of rows.entries()) {
            const date = dates[index];
            const own = date === undefined ? [] : [date];
            const isTimed = timed !== undefined && spanned !== undefined;
            for (const each of isTimed ? timed.dates(row, spanned, moment) : own) {
                const listed = placed.get(each) ?? [];
                listed.push(row);
                placed.set(each, listed);
            }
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

    /** Extend a list query to read the objects whose period or value falls in a window. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        display: ObjectCalendarDisplay,
        query: Query,
        type: ObjectType,
        timeZone: TimeZone,
        window?: TimeScale,
    ): Query {
        // read every object without a window
        if (window === undefined) {
            return query;
        }

        // compare a date field with the window's first date and the date it ends on
        const field = present(type.fields[display.by], "the calendar's field");
        const range =
            field.type === "date"
                ? {
                      gte: TimeZone.date(timeZone, window.start),
                      lt: TimeZone.date(timeZone, window.end),
                  }
                : { gte: window.start, lt: window.end };
        const timed = ObjectCalendarDisplay.timed(display, type);
        const within = timed?.within(window, timeZone) ?? { [display.by]: range };

        return {
            ...query,
            where: query.where === undefined ? within : { AND: [query.where, within] },
        };
    },
});

/** Read the date a time or date value falls on, absent for no value. */
function dateOf(value: JsonValue | undefined, timeZone: TimeZone): PlainDate | undefined {
    return typeof value === "number"
        ? TimeZone.date(timeZone, value)
        : PlainDate.safeParse(value).data;
}
