import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { type Duration, Hours, Instant, PlainTime, schema } from "@destack/schema";
import {
    defineSetting,
    defineSettingGroup,
    type SettingDefinition,
} from "@destack/setting/declare";
import { t } from "@destack/locale";
import type { Notice } from "../object/notice.ts";
import { PERSONAL_REASONS } from "../object/subscription.ts";

/** The delay of each email choice. */
export const EMAIL_DELAYS = {
    quarter: { minutes: 15 },
    hour: { hours: 1 },
    day: { days: 1 },
} as const satisfies Record<string, Duration>;

/** The most quiet hours: two spans per day for a week. */
const HOURS_COUNT = 14;

/** The most summaries a day, as mobile platforms allow twelve. */
const SUMMARY_COUNT = 12;

/** A mute of an app, a space, or an app in one space. */
const MuteShape = schema.object({
    /** The app, every app when absent. */
    package: PackageId.exactOptional(),
    /** The space, every space when absent. */
    space: schema.identifier("space").exactOptional(),
    /** When it ends, null until the person unmutes. */
    until: Instant.nullable(),
    /** What still alerts: nothing, or what concerns the person themselves. */
    allows: schema.enum(["nothing", "personal"]),
});

/** The app a notice is about, by its host. */
export interface NoticePlace {
    /** The object it is about. */
    readonly host: Pick<Notice["host"], "packageId">;
}

/** A mute of an app, a space, or an app in one space. */
export const Mute = Object.assign(MuteShape, {
    /** Report whether a mute covers a notice at a time. */
    covers(
        mute: Mute,
        occurrence: Pick<Notice, "scope" | "reason"> & NoticePlace,
        now: number,
    ): boolean {
        const isAllowed =
            mute.allows === "personal" && PERSONAL_REASONS.includes(occurrence.reason);

        return (
            !isAllowed &&
            (mute.package === undefined || mute.package === occurrence.host.packageId) &&
            (mute.space === undefined || mute.space === occurrence.scope) &&
            (mute.until === null || mute.until > now)
        );
    },
});
/** A mute of an app, a space, or an app in one space. */
export type Mute = schema.Infer<typeof MuteShape>;

/** The settings of notifications. */
export const notificationsGroup = defineSettingGroup({
    name: "notifications",
    title: t.context("title")`Notifications`,
    icon: "bell",
    color: "red",
});

/** The scope of a setting of a place: the person, with overrides for an app, a space or both. */
const PER_PLACE = {
    scope: "user",
    overrides: ["package", "space"],
} satisfies Pick<SettingDefinition, "scope" | "overrides">;

/** Whether this device shows notifications as banners. */
export const banners = defineSetting({
    name: "banners",
    group: notificationsGroup,
    title: t.context("title")`Show banners`,
    description: t`Applies only to this device.`,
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
    ...PER_PLACE,
});

/** The places a person muted, whose notifications stay in the inbox without alerting. */
export const mutes = defineSetting({
    name: "mutes",
    group: notificationsGroup,
    title: t.context("title")`Muted`,
    schema: schema.array(Mute),
    default: [],
    scope: "user",
    isHidden: true,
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
    ...PER_PLACE,
});

/** Whether time-sensitive notifications alert during quiet hours. */
export const timeSensitive = defineSetting({
    name: "timeSensitive",
    group: notificationsGroup,
    title: t.context("title")`Time-sensitive alerts`,
    description: t`Urgent notifications come through during quiet hours.`,
    schema: schema.boolean(),
    default: true,
    ...PER_PLACE,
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

/** When notifications wait in the inbox. */
export const quietHours = defineSetting({
    name: "quiet.hours",
    group: notificationsGroup,
    title: t.context("title")`Quiet hours`,
    description: t`Notifications wait in your inbox during these hours.`,
    schema: schema.array(Hours).max(HOURS_COUNT),
    default: [],
    scope: "user",
});

/** Whether notifications alert during quiet hours. */
export const quietAllowed = defineSetting({
    name: "quiet.allowed",
    group: notificationsGroup,
    title: t.context("title")`Alert during quiet hours`,
    schema: schema.boolean(),
    default: false,
    ...PER_PLACE,
    isHidden: true,
});

/** The times of day the scheduled summary goes out. */
export const summaryTimes = defineSetting({
    name: "summary.times",
    group: notificationsGroup,
    title: t.context("title")`Summary times`,
    description: t`Your summary arrives at these times.`,
    schema: schema.array(PlainTime).min(1).max(SUMMARY_COUNT),
    default: ["08:00", "18:00"],
    scope: "user",
});

/** The summary's channels besides the desktop. */
export const summaryChannels = defineSetting({
    name: "summary.channels",
    group: notificationsGroup,
    title: t.context("title")`Summary delivery`,
    description: t`Summaries also go to these places.`,
    schema: schema.array(schema.enum(["push", "email"])),
    choices: {
        push: { title: t.context("option")`Push` },
        email: { title: t.context("option")`Email` },
    },
    default: ["email"],
    scope: "user",
});

/** When to email an unread notification. */
export const email = defineSetting({
    name: "email",
    group: notificationsGroup,
    title: t.context("title")`Email`,
    description: t`Destack emails you the notifications you have not read.`,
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
