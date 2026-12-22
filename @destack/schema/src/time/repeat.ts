import * as schema from "../validate/index.ts";
import { PlainDate, Weekday } from "./plain.ts";
import { Recurrence, RecurrenceRule } from "./recurrence.ts";

/** The most single dates a repeat adds or skips, ten years of weekly changes. */
const DATE_COUNT = 520;

/** The weekend and first week of ISO 8601, which no rule reads. */
const ISO_WEEK = { weekend: [6, 7], minimalDays: 4 } as const;

/** The schema of when something repeats. */
const repeatSchema = schema
    .object({
        /** The rules it repeats by, none for one that repeats on its added dates alone. */
        rules: schema.array(RecurrenceRule),
        /** The first day of the weeks its rules count. */
        firstDay: Weekday,
        /** The further dates it happens on. */
        added: schema.array(PlainDate).max(DATE_COUNT),
        /** The dates it skips. */
        skipped: schema.array(PlainDate).max(DATE_COUNT),
    })
    .meta({ id: "schema.repeat", title: "Repeat" });
/** When something repeats, the same for every reader. */
export type Repeat = schema.Infer<typeof repeatSchema>;

/** When something repeats, after JSCalendar's recurrence rules and overrides. */
export const Repeat = Object.assign(repeatSchema, {
    /** List the dates it happens on within a range, from its first date. */
    dates(repeat: Repeat, first: PlainDate, from: PlainDate, to: PlainDate): PlainDate[] {
        // read the rules' dates and the added ones in the range
        const week = { ...ISO_WEEK, firstDay: repeat.firstDay };
        const ruled = Recurrence.dates(repeat.rules, first, from, to, week);
        const added = repeat.added.filter(
            (date) => PlainDate.compare(date, from) >= 0 && PlainDate.compare(date, to) <= 0,
        );

        // leave out the skipped dates
        const skipped = new Set(repeat.skipped);

        return [...new Set([...ruled, ...added])]
            .filter((date) => !skipped.has(date))
            .toSorted((left, right) => PlainDate.compare(left, right));
    },

    /** Skip one of its dates. */
    skip(repeat: Repeat, date: PlainDate): Repeat {
        const added = repeat.added.filter((each) => each !== date);
        const skipped = [...new Set([...repeat.skipped, date])].toSorted((left, right) =>
            PlainDate.compare(left, right),
        );

        return { ...repeat, added, skipped };
    },

    /** Split it at a date: what ends the day before, and what goes on from it, if anything. */
    split(
        repeat: Repeat,
        first: PlainDate,
        date: PlainDate,
    ): { readonly before: Repeat; readonly after: Repeat | undefined } {
        // refuse the first date, before which nothing happens
        if (PlainDate.compare(date, first) <= 0) {
            throw new RangeError(`repeat from '${first}' cannot split at '${date}'`);
        }

        // split the rules, and the single dates by their side of the date
        const week = { ...ISO_WEEK, firstDay: repeat.firstDay };
        const { before, after } = Recurrence.split(repeat.rules, first, date, week);
        const isBefore = (each: PlainDate) => PlainDate.compare(each, date) < 0;
        const isAfter = (each: PlainDate) => !isBefore(each);
        const { skipped } = repeat;
        const added = repeat.added.filter(isAfter);

        return {
            before: {
                ...repeat,
                rules: before,
                added: repeat.added.filter(isBefore),
                skipped: skipped.filter(isBefore),
            },
            after:
                after.length === 0 && added.length === 0
                    ? undefined
                    : {
                          ...repeat,
                          rules: after,
                          added,
                          skipped: skipped.filter(isAfter),
                      },
        };
    },

    /** Move it with one of its dates, its single dates by as many days. */
    move(repeat: Repeat, from: PlainDate, to: PlainDate): Repeat {
        const days = PlainDate.daysUntil(from, to);
        const moved = (dates: readonly PlainDate[]) =>
            dates.map((date) => PlainDate.add(date, { days }));

        return {
            ...repeat,
            rules: Recurrence.move(repeat.rules, from, to),
            added: moved(repeat.added),
            skipped: moved(repeat.skipped),
        };
    },
});
