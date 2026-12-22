import { space } from "@destack/account/object";
import type { Destination } from "@destack/message/object";
import { availability, type Availability, type MethodCall } from "@destack/object";
import { Duration, Instant, type PlainTime, schema, TimeZone, Hours } from "@destack/schema";
import { setting, type SettingValue } from "@destack/setting/object";
import type { Subject } from "@destack/sync";
import type { InboxEntry } from "../notification/inbox.ts";
import type { Notice } from "../object/notice.ts";
import { DeclarationReference } from "@destack/package/declare";
import {
    allowed,
    delivery,
    EMAIL_DELAYS,
    email,
    Mute,
    mutes,
    off,
    quietAllowed,
    quietHours,
    summaryChannels,
    summaryTimes,
    timeSensitive,
} from "../setting/setting.ts";
import type { NoticePlace } from "../setting/setting.ts";
import type { Recipient } from "./recipient.ts";

/** How long a status without an end holds a delivery, which a change of the status resumes. */
const STATUS_RECHECK_MILLISECONDS = 24 * 60 * 60 * 1000;

/** The reasons a destination skips a notification's occurrence. */
export const SKIP_REASONS = ["read", "unaddressed", "preference"] as const;

/** Why a destination skips a notification's occurrence. */
export type SkipReason = (typeof SKIP_REASONS)[number];

/** What routing reads of an inbox entry. */
export type RoutingEntry = Pick<InboxEntry, "isUnread"> & {
    /** The person's snooze of it. */
    readonly notification: Pick<InboxEntry["notification"], "snoozedUntil">;
    /** Who declared it, its name, when it last occurred, and how it interrupts. */
    readonly notice: Pick<
        Notice,
        "host" | "packageId" | "name" | "scope" | "reason" | "occurredAt" | "interruption"
    >;
};

/** What a destination does with a notification's occurrence now. */
export const Decision = schema.discriminatedUnion("action", [
    schema.object({
        /** Send it now. */
        action: schema.literal("send"),
    }),
    schema.object({
        /** Decide again later. */
        action: schema.literal("defer"),
        /** When to decide again. */
        until: Instant,
    }),
    schema.object({
        /** Send it in a scheduled summary. */
        action: schema.literal("summarize"),
        /** When the summary goes out. */
        at: Instant,
    }),
    schema.object({
        /** Send nothing. */
        action: schema.literal("skip"),
        /** Why. */
        reason: schema.enum(SKIP_REASONS),
    }),
]);

/** What a destination does with a notification's occurrence now. */
export type Decision = schema.Infer<typeof Decision>;

/** The fields of a person's resolved settings. */
type SettingsFields = Pick<
    Settings,
    | "isAllowed"
    | "mutes"
    | "delivery"
    | "isTimeSensitiveAllowed"
    | "off"
    | "quietHours"
    | "availability"
    | "isQuietAllowed"
    | "summaryTimes"
    | "summaryChannels"
    | "emailDelay"
>;

/** A person's settings, resolved for one package in one space. */
export class Settings {
    /** Whether the package's notifications reach the inbox and alert at all. */
    readonly isAllowed: boolean;
    /** The places the person muted. */
    readonly mutes: readonly Mute[];
    /** Whether the package's notifications alert at once or in the summary. */
    readonly delivery: "immediate" | "summary";
    /** Whether the package's time-sensitive notifications alert during quiet hours. */
    readonly isTimeSensitiveAllowed: boolean;
    /** The keys of the kinds of notification the person turned off. */
    readonly off: ReadonlySet<string>;

    /** When the person's notifications wait in the inbox. */
    readonly quietHours: readonly Hours[];
    /** The status the person set, undefined without one. */
    readonly availability: Pick<Availability, "kind" | "until"> | undefined;
    /** Whether the package's notifications alert during quiet hours. */
    readonly isQuietAllowed: boolean;

    /** The times of day the person's scheduled summary goes out. */
    readonly summaryTimes: readonly PlainTime[];
    /** The summary's channels besides the desktop. */
    readonly summaryChannels: readonly ("push" | "email")[];

    /** The delay before an email for an unread notification, or null for never. */
    readonly emailDelay: Duration | null;

    /** Create a person's resolved settings for one notification. */
    constructor(fields: SettingsFields) {
        // take how the package's notifications alert
        this.isAllowed = fields.isAllowed;
        this.mutes = fields.mutes;
        this.delivery = fields.delivery;
        this.isTimeSensitiveAllowed = fields.isTimeSensitiveAllowed;
        this.off = fields.off;

        // take the quiet hours and the summary
        this.quietHours = fields.quietHours;
        this.availability = fields.availability;
        this.isQuietAllowed = fields.isQuietAllowed;
        this.summaryTimes = fields.summaryTimes;
        this.summaryChannels = fields.summaryChannels;
        this.emailDelay = fields.emailDelay;
    }

    /** Report whether the person turned off a notice or its kind. */
    isOff(occurrence: Pick<Notice, "packageId" | "name">): boolean {
        const key = DeclarationReference.key({
            packageId: occurrence.packageId,
            name: occurrence.name,
        });

        return !this.isAllowed || this.off.has(key);
    }

    /** Report whether the person muted a notice's app or space at a time. */
    isMuted(occurrence: Pick<Notice, "scope" | "reason"> & NoticePlace, now: number): boolean {
        return this.mutes.some((mute) => Mute.covers(mute, occurrence, now));
    }

    /** Resolve a person's settings for each notice's package and space, in one read. */
    static async read(
        context: MethodCall,
        person: Subject,
        occurrences: readonly Notice[],
    ): Promise<readonly Settings[]> {
        const placed = await context.read(setting).findMany({ where: Settings.where(person) });
        const chosen = await context
            .read(availability)
            .findFirst({ where: { owner: { id: person.id } } });

        return occurrences.map((occurrence) => Settings.of(placed, person, occurrence, chosen));
    }

    /** Select a person's values of the routing settings. */
    static where(person: Subject) {
        const references = [
            allowed,
            mutes,
            delivery,
            timeSensitive,
            off,
            quietHours,
            quietAllowed,
            summaryTimes,
            summaryChannels,
            email,
        ].map(({ reference }) => ({ packageId: reference.packageId, name: reference.name }));

        return { AND: [{ scope: person.id }, { OR: references }] };
    }

    /** Resolve a person's settings for a notice's package and space from their own values. */
    static of(
        placed: readonly SettingValue[],
        person: Subject,
        occurrence: Pick<Notice, "packageId" | "scope"> & NoticePlace,
        chosen?: Pick<Availability, "kind" | "until">,
    ): Settings {
        const selection = {
            scope: person.id,
            package: occurrence.host.packageId,
            space: space.identifier(occurrence.scope),
        };
        const emailed = email.resolve(selection, placed, []).value;

        return new Settings({
            isAllowed: [occurrence.host.packageId, occurrence.packageId].every(
                (each) => allowed.resolve({ ...selection, package: each }, placed, []).value,
            ),
            mutes: mutes.resolve(selection, placed, []).value,
            delivery: delivery.resolve(selection, placed, []).value,
            isTimeSensitiveAllowed: timeSensitive.resolve(selection, placed, []).value,
            off: new Set(
                off
                    .resolve(selection, placed, [])
                    .value.map((each) => DeclarationReference.key(each)),
            ),
            quietHours: quietHours.resolve(selection, placed, []).value,
            availability: chosen,
            isQuietAllowed: quietAllowed.resolve(selection, placed, []).value,
            summaryTimes: summaryTimes.resolve(selection, placed, []).value,
            summaryChannels: summaryChannels.resolve(selection, placed, []).value,
            emailDelay: emailed === "never" ? null : EMAIL_DELAYS[emailed],
        });
    }
}

/** The routing of a person's notification occurrence to their destinations at one moment. */
export class Routing {
    /** The inbox entry routed. */
    readonly entry: RoutingEntry;
    /** Where the person receives notifications. */
    readonly recipient: Recipient;
    /** The person's settings for the notification. */
    readonly settings: Settings;
    /** The scheduled summary going out now, absent outside one. */
    readonly summaryAt: number | undefined;
    /** The moment of the routing. */
    readonly now: number;

    /** Route an entry to a recipient under their settings at a moment. */
    constructor(
        entry: RoutingEntry,
        recipient: Recipient,
        settings: Settings,
        options: { readonly summaryAt?: number },
        now: number,
    ) {
        // take the entry, the recipient, the settings and the moment
        this.entry = entry;
        this.recipient = recipient;
        this.settings = settings;
        this.summaryAt = options.summaryAt;
        this.now = now;
    }

    /** Decide what a destination does with the occurrence now, or in a summary. */
    decide(to: Destination): Decision {
        return this.#screen(to) ?? this.#summarize(to) ?? this.#interrupt(to);
    }

    /** Settle read, unaddressed, snoozed, critical and turned-off notifications. */
    #screen(to: Destination): Decision | undefined {
        // skip a notification read since it last occurred
        const { notification, notice } = this.entry;
        if (!this.entry.isUnread) {
            return { action: "skip", reason: "read" };
        }
        // skip destinations the recipient lost
        else if (!this.recipient.addresses(to)) {
            return { action: "skip", reason: "unaddressed" };
        }
        // wait out a snooze
        else if (notification.snoozedUntil !== null && notification.snoozedUntil > this.now) {
            return { action: "defer", until: notification.snoozedUntil };
        }
        // send critical notifications at once
        else if (notice.interruption === "critical") {
            return { action: "send" };
        }
        // skip silent, turned-off and muted notifications, and turned-off emails
        else if (
            notice.interruption === "silent" ||
            this.settings.isOff(notice) ||
            this.settings.isMuted(notice, this.now) ||
            (to.channel === "email" && this.settings.emailDelay === null)
        ) {
            return { action: "skip", reason: "preference" };
        }

        return undefined;
    }

    /** Decide to send passive and summarized notifications in the summary. */
    #summarize(to: Destination): Decision | undefined {
        // summarize passive notifications, and summarized ones below time-sensitive
        const { interruption } = this.entry.notice;
        const { settings } = this;
        const isSummarized =
            interruption === "passive" ||
            (settings.delivery === "summary" && interruption !== "timeSensitive");

        // skip channels the summary leaves out
        if (
            isSummarized &&
            (to.channel === "desktop" ||
                !settings.summaryChannels.some((each) => each === to.channel))
        ) {
            return { action: "skip", reason: "preference" };
        }
        // send in the summary going out now
        else if (isSummarized && this.summaryAt !== undefined) {
            return { action: "send" };
        }
        // schedule for the next summary
        else if (isSummarized) {
            return {
                action: "summarize",
                at: TimeZone.next(this.recipient.timeZone, settings.summaryTimes, this.now),
            };
        }

        return undefined;
    }

    /** Wait out quiet hours and the email delay, or send. */
    #interrupt(to: Destination): Decision {
        // read the quiet hours, whether the notification breaks through them, and when to email
        const occurrence = this.entry.notice;
        const { settings } = this;
        const end = this.#quietEnd();
        const isAllowed =
            (occurrence.interruption === "timeSensitive" && settings.isTimeSensitiveAllowed) ||
            settings.isQuietAllowed;
        const emailAt =
            to.channel === "email" && settings.emailDelay !== null
                ? occurrence.occurredAt + Duration.milliseconds(settings.emailDelay)
                : undefined;

        // wait out quiet hours
        if (end !== undefined && !isAllowed) {
            return { action: "defer", until: end };
        }
        // email once unread for a while
        else if (emailAt !== undefined && emailAt > this.now) {
            return { action: "defer", until: emailAt };
        }

        return { action: "send" };
    }

    /** Read when the person's quiet hours end, absent outside them. */
    #quietEnd(): number | undefined {
        // hold while the person is busy, looking again in a day without an end
        const { settings } = this;
        const chosen = settings.availability;
        const until = chosen?.until ?? this.now + STATUS_RECHECK_MILLISECONDS;
        const isQuiet = chosen?.kind === "busy" && until > this.now;
        const manual = isQuiet ? until : undefined;

        // take the later of the status's end and the scheduled one
        const scheduled = Hours.end(this.recipient.timeZone, settings.quietHours, this.now);
        const ends = [manual, scheduled].filter((end) => end !== undefined);

        return ends.length === 0 ? undefined : Math.max(...ends);
    }
}
