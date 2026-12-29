import { expect, test } from "@destack/test";
import { BackupSchedule } from "./backup.ts";

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** Make a backup every hour for some hours, and list the ages in hours of those left. */
function agesAfter(schedule: BackupSchedule, hours: number): number[] {
    let backups: { createdAt: number; expiresAt: number }[] = [];
    const interval = (BackupSchedule.interval(schedule) ?? Infinity) / HOUR;
    for (let hour = 0; hour <= hours; hour += interval) {
        const createdAt = hour * HOUR;
        backups = backups.filter(({ expiresAt }) => expiresAt > createdAt);
        const expiresAt = BackupSchedule.expiry(schedule, createdAt, backups);
        backups.push(...(expiresAt === undefined ? [] : [{ createdAt, expiresAt }]));
    }

    return backups.map(({ createdAt }) => hours - createdAt / HOUR).toReversed();
}

test("thin out older backups", () => {
    // back up every hour for four weeks, with three hours, two days and three weeks
    const day = 24;
    const week = 7 * day;

    expect({
        all: agesAfter({ hours: 3, days: 2, weeks: 3 }, 4 * week),
        daily: agesAfter({ hours: 0, days: 2, weeks: 0 }, 4 * week),
        weekly: agesAfter({ hours: 0, days: 0, weeks: 2 }, 4 * week),
        none: agesAfter({ hours: 0, days: 0, weeks: 0 }, 4 * week),
    }).toEqual({
        all: [0, 1, 2, day, week, 2 * week],
        daily: [0, day],
        weekly: [0, week],
        none: [],
    });
});
