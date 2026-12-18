import { schema } from "@destack/schema";

/** The microseconds in a millisecond. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/** The units durations and times count in. */
const timeUnit = schema.enum(["millisecond", "microsecond"]);
/** The unit a duration or time counts in. */
export type TimeUnit = schema.Infer<typeof timeUnit>;

/** The units durations and times count in. */
export const TimeUnit = Object.assign(timeUnit, {
    /** Convert a count of a unit to milliseconds. */
    milliseconds(value: number, unit: TimeUnit): number {
        return unit === "microsecond" ? value / MICROSECONDS_PER_MILLISECOND : value;
    },

    /** Convert milliseconds to a count of a unit. */
    count(milliseconds: number, unit: TimeUnit): number {
        return unit === "microsecond" ? milliseconds * MICROSECONDS_PER_MILLISECOND : milliseconds;
    },
});
