import { type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** Each part of a schedule, its length in milliseconds and how often it is, the longest first. */
const PERIODS = [
    ["weeks", 7 * 24 * HOUR, t.context("label")`Weekly`],
    ["days", 24 * HOUR, t.context("label")`Daily`],
    ["hours", HOUR, t.context("label")`Hourly`],
] as const;

/** For how many hours, days and weeks a space has a backup of each. */
const scheduleSchema = schema
    .object({
        /** The hours with a backup each. */
        hours: schema.int().min(0).max(168),
        /** The days with a backup each. */
        days: schema.int().min(0).max(366),
        /** The weeks with a backup each. */
        weeks: schema.int().min(0).max(520),
    })
    .meta({ id: "installation.backupSchedule", title: "Backup schedule" });
/** For how many hours, days and weeks a space has a backup of each. */
export type BackupSchedule = schema.Infer<typeof scheduleSchema>;

/** For how many hours, days and weeks a space has a backup of each. */
export const BackupSchedule = Object.assign(scheduleSchema, {
    /** Read how long the first change waits for a backup, absent without a schedule. */
    interval(schedule: BackupSchedule): number | undefined {
        return PERIODS.findLast(([part]) => schedule[part] > 0)?.[1];
    },

    /** Read how often it makes a backup, in a word. */
    title(schedule: BackupSchedule): Message {
        const period = PERIODS.findLast(([part]) => schedule[part] > 0);

        return period?.[2] ?? t.context("label")`Off`;
    },

    /** Read when a backup made now expires: the first of a week last, then the first of a day. */
    expiry(
        schedule: BackupSchedule,
        now: number,
        earlier: readonly { readonly createdAt: number; readonly expiresAt: number }[],
    ): number | undefined {
        // find the longest period without a backup that lasts as long
        const used = PERIODS.filter(([part]) => schedule[part] > 0).map(
            ([part, period]) => [period, schedule[part] * period] as const,
        );
        const open = used.find(
            ([period, lifetime]) =>
                !earlier.some(
                    ({ createdAt, expiresAt }) =>
                        createdAt > now - period && expiresAt - createdAt >= lifetime,
                ),
        );
        const [, lifetime] = open ?? used.at(-1) ?? [];

        return lifetime === undefined ? undefined : now + lifetime;
    },
});

/** The settings of a space's backups. */
export const backupsGroup = defineSettingGroup({
    name: "backups",
    title: t.context("title")`Backups`,
    page: "space",
});

/** How often a space is backed up by itself, and how long each backup stays. */
export const backupSchedule = defineSetting({
    name: "backupSchedule",
    group: backupsGroup,
    title: t.context("title")`Automatic backups`,
    description: t`Made after changes. Older ones are thinned out.`,
    schema: BackupSchedule,
    default: { hours: 24, days: 30, weeks: 52 },
    scope: "space",
});
