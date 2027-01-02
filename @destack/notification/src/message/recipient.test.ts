import { type Identifier, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { Destination } from "@destack/message/object";
import type * as accountObject from "@destack/account/object";
import {
    deliveries,
    Delivery,
    type DeliveryMode,
    EMAIL_DELAYS,
    Mute,
    mutes,
    quietAllowed,
    quietHours,
    summaryTimes,
    timeSensitive,
} from "../setting/index.ts";
import { REASONS } from "../object/subscription.ts";
import { NOTES } from "../test/notes.ts";
import { type DecisionEntry, Recipient, Settings } from "./index.ts";

/** The default email delay. */
const EMAIL_DELAY = 15 * 60_000;

/** How long the other devices wait while the person uses one. */
const ACTIVE_DELAY = 30_000;

/** Saturday 24 October 2026, 12:00 UTC, the day before Zurich leaves summer time at 01:00 UTC. */
const SATURDAY = Date.UTC(2026, 9, 24, 12, 0);

/** An hour, in milliseconds. */
const HOUR = 3_600_000;

/** The browser on the person's phone, subscribed to pushes. */
const PHONE = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a1");

/** The person receiving the notifications. */
const PERSON = schema.identifier("user").parse("user-019f5530-8000-7000-8000-0000000000a3");

/** A space the person mutes. */
const WORK = schema.identifier("space").parse("space-019f5530-8000-7000-8000-0000000000a4");

/** Another space of the person. */
const CLUB = schema.identifier("space").parse("space-019f5530-8000-7000-8000-0000000000a5");

/** The desktop the person signed in. */
const LAPTOP = schema.identifier("client").parse("client-019f5530-8000-7000-8000-0000000000a2");

test("route by the first rule", () => {
    // start from an unread, active mention the person receives everywhere, with nothing quiet
    const phone = { url: "https://push.example/phone", keys: { p256dh: "key", auth: "auth" } };
    const push: Destination = { channel: "push", client: PHONE, user: PERSON, ...phone };
    const entry: DecisionEntry = {
        isUnread: true,
        notification: { snoozedUntil: null },
        notice: {
            packageId: NOTES.id,
            host: { packageId: NOTES.id, type: "document", scope: WORK, id: "document-1" },
            name: "mention",
            scope: WORK,
            reason: "mention",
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
        links: {
            origin: "https://universe.example.test",
            settings: "https://example.test/notifications",
            icon: "https://site.example.test/icon.png",
        },
    };
    const settings = {
        mutes: mutes.definition.default,
        deliveries: deliveries.definition.default,
        isTimeSensitiveAllowed: timeSensitive.definition.default,
        quietHours: quietHours.definition.default,
        availability: undefined,
        isQuietAllowed: quietAllowed.definition.default,
        summaryTimes: summaryTimes.definition.default,
        emailDelay: EMAIL_DELAYS.quarter,
    } satisfies Partial<Settings>;
    const quiet = { availability: { kind: "busy" as const, until: SATURDAY + HOUR } };
    const desktop: Destination = { channel: "desktop", client: LAPTOP };
    const email: Destination = { channel: "email", user: PERSON };
    const summarized: Changes["settings"] = { ...receive("summary"), summaryTimes: ["18:00"] };
    const cases: readonly [string, Changes][] = [
        ["read", { entry: { isUnread: false } }],
        ["unaddressed", { recipient: { browsers: [] } }],
        ["snoozed", { entry: { notification: { snoozedUntil: SATURDAY + HOUR } } }],
        [
            "critical in quiet hours, turned off",
            {
                notice: { interruption: "critical" },
                settings: { ...quiet, ...receive("off") },
            },
        ],
        ["turned off", { settings: receive("off") }],
        ["in the inbox alone", { settings: receive("inbox") }],
        [
            "passive, chosen at once",
            { notice: { interruption: "passive" }, settings: receive("immediate") },
        ],
        [
            "silent, chosen at once",
            { notice: { interruption: "silent" }, settings: receive("immediate") },
        ],
        [
            "muted",
            { settings: { mutes: [{ space: WORK, until: SATURDAY + HOUR, allows: "nothing" }] } },
        ],
        [
            "muted earlier",
            { settings: { mutes: [{ space: WORK, until: SATURDAY - HOUR, allows: "nothing" }] } },
        ],
        [
            "muted always, emailed",
            {
                to: email,
                settings: { mutes: [{ package: NOTES.id, until: null, allows: "nothing" }] },
            },
        ],
        [
            "critical, muted",
            {
                notice: { interruption: "critical" },
                settings: { mutes: [{ package: NOTES.id, until: null, allows: "nothing" }] },
            },
        ],
        ["email turned off", { to: email, settings: { emailDelay: null } }],
        ["silent in a summary", { notice: { interruption: "silent" }, summaryAt: SATURDAY }],
        ["passive on the phone", { notice: { interruption: "passive" } }],
        ["passive by email", { to: email, notice: { interruption: "passive" } }],
        ["summarized", { to: email, settings: summarized }],
        [
            "summarized in the summary going out",
            { to: email, settings: summarized, summaryAt: SATURDAY },
        ],
        [
            "summarized on the desktop",
            {
                to: desktop,
                settings: summarized,
            },
        ],
        [
            "time-sensitive, summarized",
            {
                to: email,
                notice: { interruption: "timeSensitive" },
                settings: summarized,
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
        ["on the phone beside the desktop in use", { active: [LAPTOP] }],
        ["on the desktop in use", { to: desktop, active: [LAPTOP] }],
        ["on both devices in use", { active: [LAPTOP, PHONE] }],
        [
            "critical beside the desktop in use",
            { notice: { interruption: "critical" }, active: [LAPTOP] },
        ],
        ["on the phone after the delay", { active: [LAPTOP], now: SATURDAY + ACTIVE_DELAY }],
        ["beside a device without alerts", { recipient: { desktops: [] }, active: [LAPTOP] }],
        ["email beside the desktop in use", { to: email, active: [LAPTOP] }],
    ];

    // decide each case
    const decided = cases.map(([name, changes]) => [
        name,
        new Recipient({ ...recipient, ...changes.recipient }, PERSON).decide(changes.to ?? push, {
            entry: { ...entry, ...changes.entry, notice: { ...entry.notice, ...changes.notice } },
            settings: new Settings({ ...settings, ...changes.settings }),
            ...(changes.summaryAt === undefined ? {} : { summaryAt: changes.summaryAt }),
            active: changes.active ?? [],
            now: changes.now ?? SATURDAY,
        }),
    ]);
    expect(decided).toEqual([
        ["read", { action: "skip", reason: "read" }],
        ["unaddressed", { action: "skip", reason: "unaddressed" }],
        ["snoozed", { action: "defer", until: SATURDAY + HOUR }],
        ["critical in quiet hours, turned off", { action: "send" }],
        ["turned off", { action: "skip", reason: "preference" }],
        ["in the inbox alone", { action: "skip", reason: "preference" }],
        ["passive, chosen at once", { action: "send" }],
        ["silent, chosen at once", { action: "send" }],
        ["muted", { action: "skip", reason: "preference" }],
        ["muted earlier", { action: "send" }],
        ["muted always, emailed", { action: "skip", reason: "preference" }],
        ["critical, muted", { action: "send" }],
        ["email turned off", { action: "skip", reason: "preference" }],
        ["silent in a summary", { action: "skip", reason: "preference" }],
        ["passive on the phone", { action: "skip", reason: "preference" }],
        ["passive by email", { action: "summarize", at: Date.UTC(2026, 9, 24, 18, 0) }],
        ["summarized", { action: "summarize", at: Date.UTC(2026, 9, 24, 18, 0) }],
        ["summarized in the summary going out", { action: "send" }],
        ["summarized on the desktop", { action: "skip", reason: "preference" }],
        ["time-sensitive, summarized", { action: "summarize", at: Date.UTC(2026, 9, 24, 18, 0) }],
        ["in quiet hours", { action: "defer", until: SATURDAY + HOUR }],
        ["in quiet hours allowing the package", { action: "send" }],
        ["time-sensitive in quiet hours", { action: "send" }],
        ["time-sensitive in strict quiet hours", { action: "defer", until: SATURDAY + HOUR }],
        ["email", { action: "defer", until: SATURDAY + EMAIL_DELAY }],
        ["email after the delay", { action: "send" }],
        [
            "on the phone beside the desktop in use",
            { action: "defer", until: SATURDAY + ACTIVE_DELAY },
        ],
        ["on the desktop in use", { action: "send" }],
        ["on both devices in use", { action: "send" }],
        ["critical beside the desktop in use", { action: "send" }],
        ["on the phone after the delay", { action: "send" }],
        ["beside a device without alerts", { action: "send" }],
        ["email beside the desktop in use", { action: "defer", until: SATURDAY + EMAIL_DELAY }],
    ]);
});

test("mute an app, a space, or an app in one space", () => {
    // read notes and another app in two spaces at noon
    const places = [WORK, CLUB].flatMap((scope) =>
        [NOTES.id, mutes.package.id].map((packageId) => ({ host: { packageId }, scope })),
    );
    const read = (place: Omit<Mute, "allows">) =>
        places.map((each) =>
            Mute.covers({ ...place, allows: "nothing" }, { ...each, reason: "mention" }, SATURDAY),
        );

    // expect each mute to cover its places alone, until it ends
    expect([
        read({ space: WORK, until: null }),
        read({ package: NOTES.id, until: SATURDAY + HOUR }),
        read({ space: WORK, package: NOTES.id, until: null }),
        read({ space: WORK, until: SATURDAY }),
    ]).toEqual([
        [true, true, false, false],
        [true, false, true, false],
        [true, false, false, false],
        [false, false, false, false],
    ]);
});

test("alert of what concerns the person in a place that allows it", () => {
    const covered = REASONS.filter((reason) =>
        Mute.covers(
            { space: WORK, until: null, allows: "personal" },
            { host: { packageId: NOTES.id }, scope: WORK, reason },
            SATURDAY,
        ),
    );

    expect(covered).toEqual(["participating", "subscribed"]);
});

/** What one case changes of the base scenario. */
interface Changes {
    /** The destination, the phone by default. */
    readonly to?: Destination;
    /** The entry's changed state. */
    readonly entry?: Partial<Omit<DecisionEntry, "notice">>;
    /** The notice's changed fields. */
    readonly notice?: Partial<DecisionEntry["notice"]>;
    /** The recipient's changed fields. */
    readonly recipient?: Partial<accountObject.Recipient>;
    /** The changed settings. */
    readonly settings?: Partial<Settings>;
    /** The summary going out now, absent outside one. */
    readonly summaryAt?: number;
    /** The clients in use. */
    readonly active?: readonly Identifier<"client">[];
    /** The changed time of the decision. */
    readonly now?: number;
}

/** Write the settings of a person who receives mentions in a mode. */
function receive(mode: DeliveryMode): Pick<Settings, "deliveries"> {
    return { deliveries: Delivery.choose([], { packageId: NOTES.id, name: "mention" }, mode) };
}
