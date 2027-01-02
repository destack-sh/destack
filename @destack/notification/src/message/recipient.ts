import * as accountObject from "@destack/account/object";
import { type LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { principal } from "@destack/access";
import { Destination } from "@destack/message/object";
import { type MethodCall, ObjectError } from "@destack/object";
import { Duration, Hours, type Identifier, schema, TimeZone } from "@destack/schema";
import type { Subject } from "@destack/sync";
import type { Decision, DecisionContext } from "./decision.ts";
import type { Settings } from "./settings.ts";

/** How long a status without an end holds a delivery, which a change of the status resumes. */
const STATUS_RECHECK_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * How long the other devices wait while the person uses one.
 *
 * A large messenger ships the same 30 seconds as the default of its desktop app.
 */
const ACTIVE_DELAY_MILLISECONDS = 30_000;

/** The capability of delivering a person's notifications from their home. */
export const DELIVER_CAPABILITY = "deliver";

/** A destination a person receives notifications at: a desktop, a browser or their email. */
export type RecipientDestination = Exclude<Destination, { readonly channel: "webhook" }>;

/** Where a person receives notifications beyond the inbox, and in which language. */
export class Recipient {
    /** The language the person reads. */
    readonly locale: LocaleTag;
    /** The person's time zone. */
    readonly timeZone: TimeZone;
    /** What emails to the person link. */
    readonly links: accountObject.Recipient["links"];
    /** The destinations the person receives messages at: desktops, browsers and email. */
    readonly destinations: readonly RecipientDestination[];

    /** List a person's destinations from account's recipient row. */
    constructor(row: accountObject.Recipient, person: Identifier<"user">) {
        // take the language, the time zone and the links
        this.locale = row.locale;
        this.timeZone = row.timeZone;
        this.links = row.links;

        // list the desktops, the browsers and the email with their person
        this.destinations = [
            ...row.desktops.map((id) => ({ channel: "desktop" as const, client: id })),
            ...row.browsers.map(({ id }) => ({
                channel: "push" as const,
                client: id,
                user: person,
            })),
            ...(row.email === undefined ? [] : [{ channel: "email" as const, user: person }]),
        ];
    }

    /** Read the language and time zone of a principal, refusing one whose row has yet to arrive. */
    static async profile(
        context: Pick<MethodCall, "read">,
        subject: Subject,
    ): Promise<Pick<Recipient, "locale" | "timeZone">> {
        // read the source messages in UTC for a principal without a profile
        if (!principal.user.is(subject)) {
            return { locale: SOURCE_LOCALE, timeZone: TimeZone.utc };
        }

        // read the person's public profile
        const profile = await context
            .read(accountObject.user)
            .findFirst({ where: { id: accountObject.user.identifier(subject.id) } });

        // refuse a person whose row has yet to arrive
        if (profile === undefined) {
            throw ObjectError.of(
                "REPLICA_UNAVAILABLE",
                `principal '${subject.id}' is unavailable: its row has not replicated yet`,
            );
        }

        // take the profile's language and time zone
        const { locale, timeZone } = profile;

        return { locale, timeZone };
    }

    /** Read where a person receives notifications through account's query, acting for the home. */
    static async read(context: MethodCall, person: Subject): Promise<Recipient> {
        const id = schema.identifier("user").parse(person.id);
        const call = accountObject.user.call("recipient", { id });

        return new Recipient(await context.query(await context.delegated(), call), id);
    }

    /** Report whether the person still receives messages at a destination. */
    addresses(to: Destination): boolean {
        return this.destinations.some((known) => Destination.same(known, to));
    }

    /** Decide what a destination does with a notification now, or in a summary. */
    decide(to: Destination, context: DecisionContext): Decision {
        return (
            this.#screen(to, context) ??
            this.#summarize(to, context) ??
            this.#interrupt(to, context)
        );
    }

    /** Settle read, unaddressed, snoozed, critical and turned-off notifications. */
    #screen(to: Destination, { entry, settings, now }: DecisionContext): Decision | undefined {
        // skip a notification read since it last occurred
        const { notification, notice } = entry;
        if (!entry.isUnread) {
            return { action: "skip", reason: "read" };
        }
        // skip destinations the recipient lost
        else if (!this.addresses(to)) {
            return { action: "skip", reason: "unaddressed" };
        }
        // wait out a snooze
        else if (notification.snoozedUntil !== null && notification.snoozedUntil > now) {
            return { action: "defer", until: notification.snoozedUntil };
        }
        // send critical notifications at once
        else if (notice.interruption === "critical") {
            return { action: "send" };
        }
        // skip notifications without an email
        else if (
            ["inbox", "off"].includes(settings.mode(notice)) ||
            settings.isMuted(notice, now) ||
            (to.channel === "email" && settings.emailDelay === null)
        ) {
            return { action: "skip", reason: "preference" };
        }

        return undefined;
    }

    /** Decide to email summarized notifications in the summary. */
    #summarize(
        to: Destination,
        { entry, settings, summaryAt, now }: DecisionContext,
    ): Decision | undefined {
        // skip the other channels
        const isSummarized = settings.mode(entry.notice) === "summary";
        if (isSummarized && to.channel !== "email") {
            return { action: "skip", reason: "preference" };
        }
        // send in the summary going out now
        else if (isSummarized && summaryAt !== undefined) {
            return { action: "send" };
        }
        // schedule for the next summary
        else if (isSummarized) {
            return {
                action: "summarize",
                at: TimeZone.next(this.timeZone, settings.summaryTimes, now),
            };
        }

        return undefined;
    }

    /** Wait out quiet hours and the email delay, or send. */
    #interrupt(to: Destination, { entry, settings, active, now }: DecisionContext): Decision {
        // read the quiet hours, whether the notification breaks through them, and when to email
        const occurrence = entry.notice;
        const end = this.#quietEnd(settings, now);
        const isAllowed =
            (occurrence.interruption === "timeSensitive" && settings.isTimeSensitiveAllowed) ||
            settings.isQuietAllowed;
        const emailAt =
            to.channel === "email" && settings.emailDelay !== null
                ? occurrence.occurredAt + Duration.milliseconds(settings.emailDelay)
                : undefined;

        // read when to alert behind a device in use
        const activeAt = this.#isBehind(to, active ?? [])
            ? occurrence.occurredAt + ACTIVE_DELAY_MILLISECONDS
            : undefined;

        // wait out quiet hours
        if (end !== undefined && !isAllowed) {
            return { action: "defer", until: end };
        }
        // email once unread for a while
        else if (emailAt !== undefined && emailAt > now) {
            return { action: "defer", until: emailAt };
        }
        // alert on the device in use first
        else if (activeAt !== undefined && activeAt > now) {
            return { action: "defer", until: activeAt };
        }

        return { action: "send" };
    }

    /** Report whether the person uses another device that alerts them. */
    #isBehind(to: Destination, active: readonly Identifier<"client">[]): boolean {
        // find the devices in use among those that alert
        const isActive = (known: Destination): boolean =>
            "client" in known && active.includes(known.client);

        return "client" in to && !isActive(to) && this.destinations.some(isActive);
    }

    /** Read when the person's quiet hours end, absent outside them. */
    #quietEnd(settings: Settings, now: number): number | undefined {
        // hold while the person is busy, looking again in a day without an end
        const chosen = settings.availability;
        const until = chosen?.until ?? now + STATUS_RECHECK_MILLISECONDS;
        const isQuiet = chosen?.kind === "busy" && until > now;
        const manual = isQuiet ? until : undefined;

        // take the later of the status's end and the scheduled one
        const scheduled = Hours.end(this.timeZone, settings.quietHours, now);
        const ends = [manual, scheduled].filter((end) => end !== undefined);

        return ends.length === 0 ? undefined : Math.max(...ends);
    }
}
