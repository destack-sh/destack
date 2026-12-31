import { expect, test } from "@destack/test";
import { BackupSchedule } from "./backup.ts";

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** A day in hours. */
const DAY = 24;

/** Make a backup every hour for some days, and list the ages in days of those older than a day. */
function agesAfter(schedule: BackupSchedule, days: number): number[] {
    let backups: { createdAt: number; expiresAt: number }[] = [];
    for (let hour = 0; hour <= days * DAY; hour += 1) {
        const createdAt = hour * HOUR;
        backups = backups.filter(({ expiresAt }) => expiresAt > createdAt);
        const expiresAt = BackupSchedule.expiry(schedule, createdAt, backups);
        backups.push({ createdAt, expiresAt });
    }

    // expect one for each hour of the last day
    const ages = backups.map(({ createdAt }) => days - createdAt / HOUR / DAY).toReversed();
    expect(ages.filter((age) => age < 1)).toHaveLength(DAY);

    return ages.filter((age) => age >= 1);
}

test("thin out older backups", () => {
    // back up every hour for eight weeks
    const days = Array.from({ length: 29 }, (_, index) => index + 1);
    expect({
        week: agesAfter("week", 56),
        month: agesAfter("month", 56),
        year: agesAfter("year", 56),
    }).toEqual({
        week: days.slice(0, 6),
        month: days,
        year: [...days, 35, 42, 49, 56],
    });
});
