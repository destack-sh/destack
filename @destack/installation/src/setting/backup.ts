import { Expression } from "@destack/db";
import { type Message, t } from "@destack/locale";
import { Duration, Retention, schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** A day in milliseconds. */
const DAY = 24 * HOUR;

/** The titles of the schedules. */
const TITLES = {
    week: t.context("option")`A week`,
    month: t.context("option")`A month`,
    year: t.context("option")`A year`,
    decade: t.context("option")`Ten years`,
} as const;

/** How long the backups of a space stay. */
const scheduleSchema = schema.enum(["week", "month", "year", "decade"]);
/** How long the backups of a space stay. */
export type BackupSchedule = schema.Infer<typeof scheduleSchema>;

/** How long the backups of a space stay: hourly for a day, daily for a month, then weekly. */
export const BackupSchedule = Object.assign(scheduleSchema, {
    /** The time between two backups, in milliseconds. */
    interval: HOUR,

    /** Read a schedule's title. */
    title(schedule: BackupSchedule): Message {
        return TITLES[schedule];
    },

    /** Read when a backup made now expires: the first of a week last, then the first of a day. */
    expiry(
        schedule: BackupSchedule,
        now: number,
        earlier: readonly { readonly createdAt: number; readonly expiresAt: number }[],
    ): number {
        // list each period with how long its first backup lasts
        const longest = Duration.milliseconds(Retention[schedule]);
        const periods = [
            [7 * DAY, longest],
            [DAY, Math.min(Duration.milliseconds(Retention.month), longest)],
        ] as const;

        // find the longest period without a backup that lasts as long
        const open = periods.find(
            ([period, lifetime]) =>
                !earlier.some(
                    ({ createdAt, expiresAt }) =>
                        createdAt > now - period && expiresAt - createdAt >= lifetime,
                ),
        );
        const [, lifetime] = open ?? [HOUR, DAY];

        return now + lifetime;
    },
});

/** The settings of a space's backups. */
export const backupsGroup = defineSettingGroup({
    name: "backups",
    title: t.context("title")`Backups`,
    page: "space",
});

/** How long a space's automatic backups stay. */
export const backupSchedule = defineSetting({
    name: "backupSchedule",
    group: backupsGroup,
    title: t.context("title")`Retain backups for`,
    description: t`Destack backs up after changes, at most once an hour.`,
    schema: BackupSchedule,
    choices: {
        week: { title: TITLES.week },
        month: { title: TITLES.month },
        year: { title: TITLES.year },
        decade: { title: TITLES.decade },
    },
    default: "year",
    convert: { 2: Expression.literal("year") },
    scope: "space",
});
