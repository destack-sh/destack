import type { Duration } from "./duration.ts";

/** How long data that expires is retained: the periods every type of object picks from. */
export const Retention = {
    /** A week, to follow up on what a person reports. */
    week: { days: 7 },
    /** A month, to undo a deletion or look back on an incident. */
    month: { days: 30 },
    /** A year and 35 days, to compare a month with the one a year before and to bill late usage. */
    year: { days: 400 },
    /** Ten years, as long as invoices are stored. */
    decade: { days: 3650 },
} as const satisfies Readonly<Record<string, Duration>>;
