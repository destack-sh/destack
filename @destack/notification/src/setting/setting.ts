import { DeclarationReference } from "@destack/package/declare";
import { type Duration, Instant, PlainTime, schema, Window } from "@destack/schema";
import {
    defineSetting,
    defineSettingGroup,
    type SettingDefinition,
} from "@destack/setting/declare";
import { t } from "@destack/locale";

/** How long each choice of the email setting waits, as chat apps and issue trackers wait. */
export const EMAIL_DELAYS = {
    quarter: { minutes: 15 },
    hour: { hours: 1 },
    day: { days: 1 },
} as const satisfies Record<string, Duration>;

/** The most quiet hours windows: two per day for a week. */
const WINDOW_COUNT = 14;

/** The most summaries a day, as mobile platforms allow twelve. */
const SUMMARY_COUNT = 12;

/** The settings of notifications. */
export const notificationsGroup = defineSettingGroup({
    name: "notifications",
    title: t.context("title")`Notifications`,
    icon: "bell",
});

/** The scope of a notification setting: the person's, and each package's over it. */
const PER_PACKAGE = {
    scope: "user",
    overrides: ["package"],
} satisfies Pick<SettingDefinition, "scope" | "overrides">;

/** Whether this device shows notifications as banners. */
export const banners = defineSetting({
    name: "banners",
    group: notificationsGroup,
    title: t.context("title")`Show banners`,
    description: t`Show notifications as banners on this device.`,
    schema: schema.boolean(),
    default: true,
    scope: "device",
});

/** Whether notifications reach the inbox and alert at all. */
export const allowed = defineSetting({
    name: "allowed",
    group: notificationsGroup,
    title: t.context("title")`Allow notifications`,
    schema: schema.boolean(),
    default: true,
    ...PER_PACKAGE,
});

/** Whether notifications alert at once or in the scheduled summary. */
export const delivery = defineSetting({
    name: "delivery",
    group: notificationsGroup,
    title: t.context("title")`Delivery`,
    schema: schema.enum(["immediate", "summary"]),
    choices: {
        immediate: { title: t.context("option")`Immediately` },
        summary: { title: t.context("option")`In the summary` },
    },
    default: "immediate",
    ...PER_PACKAGE,
});

/** Whether time-sensitive notifications alert during quiet hours. */
export const timeSensitive = defineSetting({
    name: "timeSensitive",
    group: notificationsGroup,
    title: t.context("title")`Time-sensitive alerts`,
    description: t`Let urgent notifications through during quiet hours.`,
    schema: schema.boolean(),
    default: true,
    ...PER_PACKAGE,
});

/** The kinds of notification a person turned off. */
export const off = defineSetting({
    name: "off",
    group: notificationsGroup,
    title: t.context("title")`Turned off`,
    schema: schema.array(DeclarationReference),
    default: [],
    scope: "user",
    isHidden: true,
});

/** When notifications wait in the inbox, as the focus schedules of mobile platforms. */
export const quietHours = defineSetting({
    name: "quiet.hours",
    group: notificationsGroup,
    title: t.context("title")`Quiet hours`,
    description: t`Notifications wait in your inbox during these hours.`,
    schema: schema.array(Window).max(WINDOW_COUNT),
    default: [],
    scope: "user",
});

/** When quiet hours turned on by hand end, null while off. */
export const quietUntil = defineSetting({
    name: "quiet.until",
    group: notificationsGroup,
    title: t.context("title")`Quiet until`,
    schema: Instant.nullable(),
    default: null,
    scope: "user",
    isHidden: true,
});

/** Whether notifications alert during quiet hours. */
export const quietAllowed = defineSetting({
    name: "quiet.allowed",
    group: notificationsGroup,
    title: t.context("title")`Alert during quiet hours`,
    schema: schema.boolean(),
    default: false,
    ...PER_PACKAGE,
    isHidden: true,
});

/** The times of day the scheduled summary goes out. */
export const summaryTimes = defineSetting({
    name: "summary.times",
    group: notificationsGroup,
    title: t.context("title")`Summary times`,
    description: t`When to send your notification summary.`,
    schema: schema.array(PlainTime).min(1).max(SUMMARY_COUNT),
    default: ["08:00", "18:00"],
    scope: "user",
});

/** The channels other than the desktop the scheduled summary goes out on. */
export const summaryChannels = defineSetting({
    name: "summary.channels",
    group: notificationsGroup,
    title: t.context("title")`Summary delivery`,
    description: t`Where to send summaries besides this device.`,
    schema: schema.array(schema.enum(["push", "email"])),
    choices: {
        push: { title: t.context("option")`Push` },
        email: { title: t.context("option")`Email` },
    },
    default: ["email"],
    scope: "user",
});

/** When to email a notification the person has not read elsewhere, if ever. */
export const email = defineSetting({
    name: "email",
    group: notificationsGroup,
    title: t.context("title")`Email`,
    description: t`Email notifications you have not read elsewhere.`,
    schema: schema.enum(["never", "quarter", "hour", "day"]),
    choices: {
        never: { title: t.context("option")`Never` },
        quarter: { title: t.context("option")`After 15 minutes` },
        hour: { title: t.context("option")`After an hour` },
        day: { title: t.context("option")`After a day` },
    },
    default: "quarter",
    scope: "user",
});
