import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { Destination } from "@destack/message/object";
import type * as accountObject from "@destack/account/object";
import {
    allowed,
    delivery,
    EMAIL_DELAYS,
    quietAllowed,
    quietHours,
    quietUntil,
    summaryChannels,
    summaryTimes,
    timeSensitive,
} from "../setting/index.ts";
import { NOTES } from "../test/notes.ts";
import { Recipient, Routing, type RoutingEntry, Settings } from "./index.ts";

/** How long an email waits by default: a quarter hour. */
const EMAIL_DELAY = 15 * 60_000;

/** Saturday 24 October 2026, 12:00 UTC, the day before Zurich leaves summer time at 01:00 UTC. */
const SATURDAY = Date.UTC(2026, 9, 24, 12, 0);

/** An hour, in milliseconds. */
const HOUR = 3_600_000;

/** The browser on the person's phone, subscribed to pushes. */
const PHONE = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a1");

/** The person receiving the notifications. */
const PERSON = schema.identifier("user").parse("user-019f5530-8000-7000-8000-0000000000a3");

/** The desktop the person signed in. */
const LAPTOP = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a2");

test("route by the first rule", () => {
    // start from an unread, active mention the person receives everywhere, with nothing quiet
    const phone = { url: "https://push.example/phone", keys: { p256dh: "key", auth: "auth" } };
    const push: Destination = { channel: "push", client: PHONE, user: PERSON, ...phone };
    const entry: RoutingEntry = {
        isUnread: true,
        notification: { snoozedUntil: null },
        notice: {
            packageId: NOTES.id,
            name: "mention",
            occurredAt: SATURDAY,
            interruption: "active",
        },
    };
    const recipient: accountObject.Recipient = {
        desktops: [LAPTOP],
        browsers: [{ id: PHONE, ...phone }],
        email: "dana@example.com",
        timeZone: "UTC",
        locale: "en",
    };
    const settings = {
        isAllowed: allowed.definition.default,
        delivery: delivery.definition.default,
        isTimeSensitiveAllowed: timeSensitive.definition.default,
        off: new Set<string>(),
        quietHours: quietHours.definition.default,
        quietUntil: quietUntil.definition.default,
        isQuietAllowed: quietAllowed.definition.default,
        summaryTimes: summaryTimes.definition.default,
        summaryChannels: summaryChannels.definition.default,
        emailDelay: EMAIL_DELAYS.quarter,
    } satisfies Partial<Settings>;
    const quiet = { quietUntil: SATURDAY + HOUR };
    const desktop: Destination = { channel: "desktop", client: LAPTOP };
    const email: Destination = { channel: "email", address: "dana@example.com" };
    const summarized: Changes["settings"] = {
        delivery: "summary",
        summaryTimes: ["18:00"],
        summaryChannels: ["push"],
    };
    const cases: readonly [string, Changes][] = [
        ["read", { entry: { isUnread: false } }],
        ["unaddressed", { recipient: { browsers: [] } }],
        ["snoozed", { entry: { notification: { snoozedUntil: SATURDAY + HOUR } } }],
        [
            "critical in quiet hours, turned off",
            {
                notice: { interruption: "critical" },
                settings: { ...quiet, isAllowed: false },
            },
        ],
        ["turned off", { settings: { isAllowed: false } }],
        ["kind turned off", { settings: { off: new Set([`${NOTES.id}/mention`]) } }],
        ["email turned off", { to: email, settings: { emailDelay: null } }],
        ["passive", { notice: { interruption: "passive" } }],
        ["summarized", { settings: summarized }],
        ["summarized in the summary going out", { settings: summarized, summaryAt: SATURDAY }],
        [
            "summarized on the desktop",
            {
                to: desktop,
                settings: { delivery: "summary" },
            },
        ],
        [
            "time-sensitive, summarized",
            {
                notice: { interruption: "timeSensitive" },
                settings: { delivery: "summary" },
            },
        ],
        ["in quiet hours", { settings: quiet }],
        ["in quiet hours allowing the package", { settings: { ...quiet, isQuietAllowed: true } }],
        [
            "time-sensitive in quiet hours",
            { notice: { interruption: "timeSensitive" }, settings: quiet },
        ],
        [
            "time-sensitive in strict quiet hours",
            {
                notice: { interruption: "timeSensitive" },
                settings: { ...quiet, isTimeSensitiveAllowed: false },
            },
        ],
        ["email", { to: email }],
        ["email after the delay", { to: email, now: SATURDAY + EMAIL_DELAY }],
    ];

    // decide each case
    const decided = cases.map(([name, changes]) => [
        name,
        new Routing(
            { ...entry, ...changes.entry, notice: { ...entry.notice, ...changes.notice } },
            new Recipient({ ...recipient, ...changes.recipient }, PERSON),
            new Settings({ ...settings, ...changes.settings }),
            changes.summaryAt === undefined ? {} : { summaryAt: changes.summaryAt },
            changes.now ?? SATURDAY,
        ).decide(changes.to ?? push),
    ]);
    expect(decided).toEqual([
        ["read", { action: "skip", reason: "read" }],
        ["unaddressed", { action: "skip", reason: "unaddressed" }],
        ["snoozed", { action: "defer", until: SATURDAY + HOUR }],
        ["critical in quiet hours, turned off", { action: "send" }],
        ["turned off", { action: "skip", reason: "preference" }],
        ["kind turned off", { action: "skip", reason: "preference" }],
        ["email turned off", { action: "skip", reason: "preference" }],
        ["passive", { action: "skip", reason: "preference" }],
        ["summarized", { action: "summarize", at: Date.UTC(2026, 9, 24, 18, 0) }],
        ["summarized in the summary going out", { action: "send" }],
        ["summarized on the desktop", { action: "skip", reason: "preference" }],
        ["time-sensitive, summarized", { action: "send" }],
        ["in quiet hours", { action: "defer", until: SATURDAY + HOUR }],
        ["in quiet hours allowing the package", { action: "send" }],
        ["time-sensitive in quiet hours", { action: "send" }],
        ["time-sensitive in strict quiet hours", { action: "defer", until: SATURDAY + HOUR }],
        ["email", { action: "defer", until: SATURDAY + EMAIL_DELAY }],
        ["email after the delay", { action: "send" }],
    ]);
});

/** What one case changes of the base scenario. */
interface Changes {
    /** The destination, the phone by default. */
    readonly to?: Destination;
    /** The entry's changed state. */
    readonly entry?: Partial<Omit<RoutingEntry, "notice">>;
    /** The notice's changed fields. */
    readonly notice?: Partial<RoutingEntry["notice"]>;
    /** The recipient's changed fields. */
    readonly recipient?: Partial<accountObject.Recipient>;
    /** The changed settings. */
    readonly settings?: Partial<Settings>;
    /** The summary going out now, absent outside one. */
    readonly summaryAt?: number;
    /** The changed time of the decision. */
    readonly now?: number;
}
