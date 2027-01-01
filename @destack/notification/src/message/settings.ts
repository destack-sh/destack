import { space } from "@destack/account/object";
import { availability, type Availability, type MethodCall } from "@destack/object";
import type { Duration, Hours, PlainTime } from "@destack/schema";
import { setting, type SettingValue } from "@destack/setting/object";
import type { Subject } from "@destack/sync";
import type { Notice } from "../object/notice.ts";
import {
    deliveries,
    Delivery,
    type DeliveryMode,
    EMAIL_DELAYS,
    email,
    Mute,
    mutes,
    quietAllowed,
    quietHours,
    summaryTimes,
    timeSensitive,
} from "../setting/setting.ts";
import type { NoticePlace } from "../setting/setting.ts";

/** The fields of a person's resolved settings. */
type SettingsFields = Pick<
    Settings,
    | "mutes"
    | "deliveries"
    | "isTimeSensitiveAllowed"
    | "quietHours"
    | "availability"
    | "isQuietAllowed"
    | "summaryTimes"
    | "emailDelay"
>;

/** A person's settings, resolved for one package in one space. */
export class Settings {
    /** The places the person muted. */
    readonly mutes: readonly Mute[];
    /** How the person receives each kind of notification that they chose a mode for. */
    readonly deliveries: readonly Delivery[];
    /** Whether time-sensitive notifications alert during quiet hours. */
    readonly isTimeSensitiveAllowed: boolean;

    /** When the person's notifications wait in the inbox. */
    readonly quietHours: readonly Hours[];
    /** The status the person set, undefined without one. */
    readonly availability: Pick<Availability, "kind" | "until"> | undefined;
    /** Whether the package's notifications alert during quiet hours. */
    readonly isQuietAllowed: boolean;

    /** The times of day the person's scheduled summary goes out. */
    readonly summaryTimes: readonly PlainTime[];

    /** The delay before an email for an unread notification, or null for never. */
    readonly emailDelay: Duration | null;

    /** Create a person's resolved settings for one notification. */
    constructor(fields: SettingsFields) {
        // take how the notifications alert
        this.mutes = fields.mutes;
        this.deliveries = fields.deliveries;
        this.isTimeSensitiveAllowed = fields.isTimeSensitiveAllowed;

        // take the quiet hours and the summary
        this.quietHours = fields.quietHours;
        this.availability = fields.availability;
        this.isQuietAllowed = fields.isQuietAllowed;
        this.summaryTimes = fields.summaryTimes;
        this.emailDelay = fields.emailDelay;
    }

    /** Read how the person receives a notice of its kind. */
    mode(occurrence: Pick<Notice, "packageId" | "name" | "interruption">): DeliveryMode {
        return Delivery.mode(this.deliveries, occurrence, occurrence.interruption);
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

    /** Select a person's values of these settings. */
    static where(person: Subject) {
        const references = [
            mutes,
            deliveries,
            timeSensitive,
            quietHours,
            quietAllowed,
            summaryTimes,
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
            mutes: mutes.resolve(selection, placed, []).value,
            deliveries: deliveries.resolve(selection, placed, []).value,
            isTimeSensitiveAllowed: timeSensitive.resolve(selection, placed, []).value,
            quietHours: quietHours.resolve(selection, placed, []).value,
            availability: chosen,
            isQuietAllowed: quietAllowed.resolve(selection, placed, []).value,
            summaryTimes: summaryTimes.resolve(selection, placed, []).value,
            emailDelay: emailed === "never" ? null : EMAIL_DELAYS[emailed],
        });
    }
}
