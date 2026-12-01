import { nth, present, schema, found } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import {
    notification,
    subscription,
    activity,
    Notification,
    activityShape,
} from "../object/index.ts";
import { document, documentParent, NOTES, review, change } from "../test/notes.ts";
import { TestNotification, type Person } from "../test/notification.ts";
import { eq, Table } from "@destack/db";
import { type Destination, message } from "@destack/message/object";
import { focus, summarySchedule, preferences } from "../setting/index.ts";
import { Recipient, Routing, type RoutingEntry, Settings } from "../message/index.ts";
import * as accountObject from "@destack/account/object";
import { Subject, type Page, RequestId, Scope } from "@destack/sync";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { journal, QueriesParameters, Shape } from "@destack/object";
import objectPackage from "@destack/object/package";
import { Account, account, space } from "@destack/account/object";
import { subjectContext } from "@destack/object/test";
import { decrypt } from "@destack/message/test";
import { Preference } from "../preference/index.ts";

test("coalesce notifications", async () => {
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.call(
        "alice",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );

    // publish as bob, and replace the owner's notification by its key once she read it
    await fixture.call(
        "bob",
        document.call("publish", { ...fixture.scope, id: plan.id, state: "publishing" }),
    );
    await fixture.simulation.idle();
    const status = nth((await fixture.inbox("alice")).entries, 0);
    await fixture.call(
        "alice",
        notification.call("read", {
            ...fixture.homeScope("alice"),
            id: status.notification.id,
        }),
    );
    await fixture.wait(1);
    await fixture.call(
        "bob",
        document.call("publish", { ...fixture.scope, id: plan.id, state: "published" }),
    );
    await fixture.simulation.idle();

    // show it unread again, its read marker older than the new occurrence, emailing nothing by preference
    const replaced = nth((await fixture.inbox("alice")).entries, 0);
    expect([
        replaced.notification.id === status.notification.id,
        [
            replaced.activity.payload,
            replaced.activity.count,
            replaced.isUnread,
            replaced.activity.occurredAt === fixture.clock.now(),
        ],
        (await fixture.messages("alice", replaced.notification.id)).map((row) => [
            row.to.channel,
            row.status,
            row.reason,
        ]),
    ]).toEqual([true, [{ state: "published" }, 1, true, true], []]);

    // collapse three changes within the burst window into one by its last editor, and start another after it
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "First" }),
    );
    await fixture.wait(5);
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Second" }),
    );
    await fixture.wait(5);
    await fixture.call(
        "carol",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Third" }),
    );
    await fixture.wait(6);
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Fourth" }),
    );
    await fixture.simulation.idle();
    expect([
        (await fixture.inbox("alice")).unread(),
        (await fixture.activities()).map((row) => [
            row.name,
            row.payload,
            row.count,
            row.reason,
            row.actor.id,
        ]),
    ]).toEqual([
        3,
        [
            ["status", { state: "published" }, 1, "author", fixture.subject("bob").id],
            ["change", { summary: "Third" }, 3, "subscribed", fixture.subject("carol").id],
            ["change", { summary: "Fourth" }, 1, "subscribed", fixture.subject("bob").id],
        ],
    ]);
});

test("plan notifications", async () => {
    // open bob's home, mention him once and plan his notification
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("bob");
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@bob, look",
            mentions: [fixture.subject("bob")],
        }),
    );
    await fixture.simulation.idle();
    const [mentioned] = await home.database.select().from(activity.table);
    const { id, occurredAt } = present(mentioned, "bob's activity");
    const table = notification.table;
    const planned = async () =>
        (await home.database.select({ plannedAt: table.plannedAt }).from(table)).map(
            (row) => row.plannedAt,
        );
    const occur = async (at: number) => {
        await home.database.transaction(
            async (transaction) =>
                await transaction
                    .update(activity.table)
                    .set({ occurredAt: at })
                    .where(eq(activity.table.id, id)),
        );
        await fixture.simulation.idle();
    };
    const first = await planned();

    // plan it again once it was planned before a later occurrence, then once it is missing
    await home.database.transaction(
        async (transaction) => await transaction.update(table).set({ plannedAt: occurredAt - 1 }),
    );
    await occur(occurredAt + 1);
    const stale = await planned();
    await home.database.transaction(async (transaction) => await transaction.delete(table));
    await occur(occurredAt + 2);
    const missing = await planned();
    expect({ first, stale, missing }).toEqual({
        first: [occurredAt],
        stale: [occurredAt + 1],
        missing: [occurredAt + 2],
    });
});

/** How long an email waits in the scenarios: a quarter hour. */
const EMAIL_DELAY = 15 * 60_000;

/** Saturday 24 October 2026, 12:00 UTC, the day before Vienna leaves summer time at 01:00 UTC. */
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
        activity: { packageId: NOTES.id, occurredAt: SATURDAY, interruption: "active" },
    };
    const recipient: accountObject.Recipient = {
        desktops: [LAPTOP],
        browsers: [{ id: PHONE, ...phone }],
        email: "dana@example.com",
        timeZone: "UTC",
        locale: "en",
    };
    const settings = {
        preference: { channels: ["desktop", "push", "email"], delivery: "immediate" },
        focus: focus.definition.default,
        summarySchedule: summarySchedule.definition.default,
    } satisfies Partial<Settings>;
    const focused = { ...settings.focus, until: SATURDAY + HOUR };
    const desktop: Destination = { channel: "desktop", client: LAPTOP };
    const email: Destination = { channel: "email", address: "dana@example.com" };
    const summarized: Changes["settings"] = {
        preference: { channels: ["push"], delivery: "summary" },
        summarySchedule: { times: ["18:00"], channels: ["push"] },
    };
    const cases: readonly [string, Changes][] = [
        ["read", { entry: { isUnread: false } }],
        ["unaddressed", { recipient: { browsers: [] } }],
        ["snoozed", { entry: { notification: { snoozedUntil: SATURDAY + HOUR } } }],
        [
            "critical in a focus, turned off",
            {
                activity: { interruption: "critical" },
                settings: { focus: focused, preference: { channels: [], delivery: "immediate" } },
            },
        ],
        [
            "turned off",
            { settings: { preference: { channels: ["desktop"], delivery: "immediate" } } },
        ],
        ["passive", { activity: { interruption: "passive" } }],
        ["summarized", { settings: summarized }],
        ["summarized in the summary going out", { settings: summarized, summaryAt: SATURDAY }],
        [
            "summarized on the desktop",
            {
                to: desktop,
                settings: { preference: { channels: ["desktop"], delivery: "summary" } },
            },
        ],
        [
            "time-sensitive, summarized",
            {
                activity: { interruption: "timeSensitive" },
                settings: { preference: { channels: ["push"], delivery: "summary" } },
            },
        ],
        ["in a focus", { settings: { focus: focused } }],
        [
            "in a focus allowing the app",
            { settings: { focus: { ...focused, allowed: [NOTES.id] } } },
        ],
        [
            "time-sensitive in a focus",
            { activity: { interruption: "timeSensitive" }, settings: { focus: focused } },
        ],
        [
            "time-sensitive in a strict focus",
            {
                activity: { interruption: "timeSensitive" },
                settings: { focus: { ...focused, isTimeSensitiveAllowed: false } },
            },
        ],
        ["email", { to: email }],
        ["email after the delay", { to: email, now: SATURDAY + EMAIL_DELAY }],
    ];

    // decide each case
    const decided = cases.map(([name, changes]) => [
        name,
        new Routing(
            { ...entry, ...changes.entry, activity: { ...entry.activity, ...changes.activity } },
            new Recipient({ ...recipient, ...changes.recipient }, PERSON),
            new Settings({ ...settings, ...changes.settings }),
            {
                emailDelay: EMAIL_DELAY,
                ...(changes.summaryAt === undefined ? {} : { summaryAt: changes.summaryAt }),
            },
            changes.now ?? SATURDAY,
        ).decide(changes.to ?? push),
    ]);
    expect(decided).toEqual([
        ["read", { action: "skip", reason: "read" }],
        ["unaddressed", { action: "skip", reason: "unaddressed" }],
        ["snoozed", { action: "defer", until: SATURDAY + HOUR }],
        ["critical in a focus, turned off", { action: "send" }],
        ["turned off", { action: "skip", reason: "preference" }],
        ["passive", { action: "skip", reason: "preference" }],
        ["summarized", { action: "summarize", at: Date.UTC(2026, 9, 24, 18, 0) }],
        ["summarized in the summary going out", { action: "send" }],
        ["summarized on the desktop", { action: "skip", reason: "preference" }],
        ["time-sensitive, summarized", { action: "send" }],
        ["in a focus", { action: "defer", until: SATURDAY + HOUR }],
        ["in a focus allowing the app", { action: "send" }],
        ["time-sensitive in a focus", { action: "send" }],
        ["time-sensitive in a strict focus", { action: "defer", until: SATURDAY + HOUR }],
        ["email", { action: "defer", until: SATURDAY + EMAIL_DELAY }],
        ["email after the delay", { action: "send" }],
    ]);
});

/** What one case changes of the base scenario. */
interface Changes {
    /** The destination, the phone by default. */
    readonly to?: Destination;
    /** The entry's changed state. */
    readonly entry?: Partial<Omit<RoutingEntry, "activity">>;
    /** The activity's changed fields. */
    readonly activity?: Partial<RoutingEntry["activity"]>;
    /** The recipient's changed fields. */
    readonly recipient?: Partial<accountObject.Recipient>;
    /** The changed settings. */
    readonly settings?: Partial<Settings>;
    /** The summary going out now, absent outside one. */
    readonly summaryAt?: number;
    /** The changed time of the decision. */
    readonly now?: number;
}

test("expand announcements", async () => {
    await using fixture = await TestNotification.open({ batch: 2 });
    const { scope } = fixture;
    const states = async () =>
        byRecipient(
            (await fixture.activities()).map((row) => [
                Subject.key(row.recipient),
                row.reason,
                row.count,
            ]),
        );
    const owner = Subject.key(fixture.space.owner.subject);
    const state = (person: Person, reason: string, count: number) => [
        Subject.key(fixture.subject(person)),
        reason,
        count,
    ];

    // subscribe the author and four viewers to a document
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        subscription.call("create", { ...scope, ...documentParent(plan.id) }),
    );
    for (const viewer of ["bob", "carol", "dave", "erin"] as const) {
        await fixture.call(
            "alice",
            document.call("grant", {
                ...scope,
                id: plan.id,
                relation: "viewer",
                subject: fixture.subject(viewer),
            }),
        );
        await fixture.call(
            viewer,
            subscription.call("create", { ...scope, ...documentParent(plan.id) }),
        );
    }

    // announce the document to its subscribers as one announcement, expanded two at a time
    await fixture.call(
        "alice",
        document.call("broadcast", { ...scope, id: plan.id, audience: "subscribers" }),
    );
    await fixture.simulation.idle();
    const subscribed = await states();

    // announce it to the space's members, its account's owner among them, collapsing into their unread notifications
    for (const member of ["alice", "bob", "carol"] as const) {
        await fixture.join(member);
    }
    await fixture.call(
        "alice",
        document.call("broadcast", { ...scope, id: plan.id, audience: "members" }),
    );
    await fixture.simulation.idle();
    const members = await states();

    // announce it to the users with edit, found through their grants, in batches of two
    for (const editor of ["dave", "erin"] as const) {
        await fixture.call(
            "alice",
            document.call("grant", {
                ...scope,
                id: plan.id,
                relation: "editor",
                subject: fixture.subject(editor),
            }),
        );
    }
    await fixture.call(
        "alice",
        document.call("broadcast", { ...scope, id: plan.id, audience: "editors" }),
    );
    await fixture.simulation.idle();
    const editors = await states();

    expect([subscribed, members, editors]).toEqual([
        byRecipient([
            state("bob", "subscribed", 1),
            state("carol", "subscribed", 1),
            state("dave", "subscribed", 1),
            state("erin", "subscribed", 1),
        ]),
        byRecipient([
            [owner, "mention", 1],
            state("bob", "mention", 2),
            state("carol", "mention", 2),
            state("dave", "subscribed", 1),
            state("erin", "subscribed", 1),
        ]),
        byRecipient([
            [owner, "mention", 2],
            state("bob", "mention", 2),
            state("carol", "mention", 2),
            state("dave", "mention", 2),
            state("erin", "mention", 2),
        ]),
    ]);
});

test("notify by subscription reason", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // subscribe bob by a mention, carol and dave by hand
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan" }),
    );
    for (const viewer of ["bob", "carol", "dave"] as const) {
        await fixture.call(
            "alice",
            document.call("grant", {
                ...scope,
                id: plan.id,
                relation: "viewer",
                subject: fixture.subject(viewer),
            }),
        );
    }
    await fixture.call(
        "alice",
        document.call("remark", {
            ...scope,
            id: plan.id,
            text: "@bob, a look?",
            mentions: [fixture.subject("bob")],
        }),
    );
    for (const viewer of ["carol", "dave"] as const) {
        await fixture.call(
            viewer,
            subscription.call("create", { ...scope, ...documentParent(plan.id) }),
        );
    }

    // announce to the subscribers but dave, as a call that told dave already
    await fixture.call(
        "alice",
        document.call("broadcast", {
            ...scope,
            id: plan.id,
            audience: "subscribers",
            excluded: [fixture.subject("dave")],
        }),
    );
    await fixture.simulation.idle();
    const announced = (await fixture.activities()).filter((row) => row.name === "change");
    expect(byRecipient(announced.map((row) => [Subject.key(row.recipient), row.reason]))).toEqual(
        byRecipient([
            [Subject.key(fixture.subject("bob")), "mention"],
            [Subject.key(fixture.subject("carol")), "subscribed"],
        ]),
    );
});

/** Order rows by their first column, a recipient's key, as signed-in people's keys vary by run. */
function byRecipient(rows: readonly (readonly unknown[])[]): readonly (readonly unknown[])[] {
    return rows.toSorted((left, right) => String(left[0]).localeCompare(String(right[0])));
}

test("defer through quiet hours", async () => {
    await using fixture = await TestNotification.open();

    // give carol a laptop, the client she signed in on, a studio desktop, and quiet hours from 11:00 to 14:00 in Vienna on Mondays, now noon there
    const laptop = fixture.client("carol");
    const studio = await fixture.desktop("carol");
    await fixture.contact("carol", { timeZone: "Europe/Vienna" });
    await fixture.set("carol", focus, {
        schedules: [{ days: [1], from: "11:00", to: "14:00" }],
        allowed: [],
        isTimeSensitiveAllowed: true,
    });

    // mention carol, whose delivery waits for the end of her quiet hours at 12:00 UTC
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@carol, a question",
            mentions: [fixture.subject("carol")],
        }),
    );
    await fixture.simulation.idle();
    const mentioned = nth((await fixture.inbox("carol")).entries, 0).notification;
    const end = Date.UTC(2026, 8, 28, 12, 0);
    const { space: home } = await fixture.home("carol");
    const desktops = async () =>
        (await home.database.select().from(message.table))
            .map((row) => Table.record(message.table, row))
            .filter((row) => Notification.from(row) === mentioned.id)
            .flatMap((row) =>
                row.to.channel === "desktop"
                    ? [
                          {
                              id: row.id,
                              client: row.to.client,
                              status: row.status,
                              reason: row.reason,
                          },
                      ]
                    : [],
            )
            .toSorted((left, right) => left.client.localeCompare(right.client));
    const read = async () => (await desktops()).map((row) => [row.client, row.status, row.reason]);
    expect(await read()).toEqual([]);

    // sign carol out of the studio, then show the notification on the laptop once the quiet hours end
    await fixture.revoke("carol", studio);
    await fixture.reach(end);
    expect([fixture.clock.now(), await read()]).toEqual([end, [[laptop, "sent", null]]]);

    // mark the laptop's message delivered as the laptop receives it, twice alike
    const [shown] = (await desktops()).map((row) => row.id);
    const receive = (id: string | undefined) =>
        refusal(
            fixture.call(
                "carol",
                message.call("receive", {
                    ...message.in(fixture.homeScope("carol").spaceId),
                    id: present(id, "a desktop message"),
                }),
            ),
        );
    const first = await receive(shown);
    await fixture.wait(1);
    const again = await receive(shown);
    expect([first, again, await read()]).toEqual(["done", "done", [[laptop, "delivered", null]]]);
});

test("push to phones", async () => {
    await using fixture = await TestNotification.open();

    // give bob two phones, the old one forgotten by its push service
    const old = await fixture.browser("bob", "/bob-old");
    const phone = await fixture.browser("bob", "/bob-new");
    fixture.pushes.gone.add(old.url);

    // mention bob on a document he views
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@bob, a question",
            mentions: [fixture.subject("bob")],
        }),
    );
    await fixture.simulation.idle();

    // send one push to each phone, failing the old phone's as gone
    const mentioned = nth((await fixture.inbox("bob")).entries, 0);
    const messages = await fixture.messages("bob", mentioned.notification.id);
    expect({
        pushed: fixture.pushes.requests.map((request) => request.url).toSorted(),
        messages: messages
            .flatMap((row) =>
                row.to.channel === "push" ? [[row.to.client, row.status, row.reason]] : [],
            )
            .toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
    }).toEqual({
        pushed: [phone.url, old.url],
        messages: [
            [old.id, "failed", "RECIPIENT_GONE_NOT_FOUND"],
            [phone.id, "sent", null],
        ].toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
    });
});

test("push review requests", async () => {
    await using fixture = await TestNotification.open();

    // give bob a phone and a focus for the next two hours, and let him subscribe to a document he edits
    await fixture.browser("bob", "/bob");
    const end = fixture.clock.now() + 120 * 60_000;
    await fixture.set("bob", focus, {
        schedules: [],
        allowed: [],
        isTimeSensitiveAllowed: true,
        until: end,
    });
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "bob",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );

    // ask bob for approval and change the document, alerting his phone only for the time-sensitive request
    await fixture.call(
        "alice",
        document.call("request", {
            ...fixture.scope,
            id: plan.id,
            reviewer: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Rewrote the intro" }),
    );
    await fixture.simulation.idle();
    const inbox = await fixture.inbox("bob");
    const { entries } = inbox;
    const request = entries.find((entry) => review.is(entry.activity));
    const changeEntry = entries.find((entry) => !review.is(entry.activity));
    if (request === undefined || changeEntry === undefined) {
        throw new TypeError("bob lacks the review request or the change");
    }
    const sent = async () =>
        (await fixture.messages("bob", changeEntry.notification.id)).map((row) => [
            row.to.channel,
            row.status,
        ]);
    const topic = request.notification.id.slice("notification-".length).replaceAll("-", "");
    expect([
        inbox.unread(),
        fixture.pushes.requests.map((pushed) => [pushed.urgency, pushed.topic]),
        await sent(),
    ]).toEqual([2, [["high", topic]], []]);

    // approve on the activity in the document's space, then read the notification in the home
    const refused = await refusal(
        fixture.call(
            "bob",
            activity.call("act", {
                ...fixture.scope,
                id: request.activity.id,
                action: "document.approve",
                text: "looks good",
            }),
        ),
    );
    expect(refused).toEqual([
        "BAD_REQUEST",
        "TEXT_INVALID",
        "action 'document.approve' of 'review' is invalid: it takes text exactly when it declares text",
    ]);
    await fixture.call(
        "bob",
        activity.call("act", {
            ...fixture.scope,
            id: request.activity.id,
            action: "document.approve",
        }),
    );
    await fixture.call(
        "bob",
        notification.call("read", {
            ...fixture.homeScope("bob"),
            id: request.notification.id,
        }),
    );
    await fixture.simulation.idle();
    expect([
        (await fixture.call("bob", document.call("get", { ...fixture.scope, id: plan.id })))
            .approvedBy,
        (
            await fixture.call(
                "bob",
                notification.call("get", {
                    ...fixture.homeScope("bob"),
                    id: request.notification.id,
                }),
            )
        )["readAt"],
        (await fixture.inbox("bob")).unread(),
    ]).toEqual([fixture.subject("bob"), fixture.clock.now(), 1]);

    // snooze the change past the focus, off the badge and the phone
    const until = end + 60 * 60_000;
    await fixture.call(
        "bob",
        notification.call("snooze", {
            ...fixture.homeScope("bob"),
            id: changeEntry.notification.id,
            until,
        }),
    );
    const snoozed = (await fixture.inbox("bob")).unread();
    await fixture.wait(120);
    expect([snoozed, fixture.pushes.requests.length, await sent()]).toEqual([0, 1, []]);

    // wake the change once the snooze ends, badging and alerting again
    await fixture.wait(60);
    expect([
        (await fixture.inbox("bob")).unread(),
        fixture.pushes.requests.map((pushed) => pushed.urgency),
        await sent(),
    ]).toEqual([
        1,
        ["high", "normal"],
        [
            ["desktop", "sent"],
            ["email", "sent"],
            ["push", "sent"],
        ],
    ]);
});

test("follow access changes", async () => {
    await using fixture = await TestNotification.open();

    // give carol a phone and quiet hours from 11:00 to 14:00 in Vienna on Mondays, now noon there
    await fixture.contact("carol", { timeZone: "Europe/Vienna" });
    await fixture.browser("carol", "/carol");
    await fixture.set("carol", focus, {
        schedules: [{ days: [1], from: "11:00", to: "14:00" }],
        allowed: [],
        isTimeSensitiveAllowed: true,
    });

    // mention carol on a document she views and schedule the alerts for the end of her quiet hours at 12:00 UTC
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    const { id: relationship } = await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@carol, a question",
            mentions: [fixture.subject("carol")],
        }),
    );
    await fixture.simulation.idle();
    const mentioned = nth((await fixture.inbox("carol")).entries, 0);
    const end = Date.UTC(2026, 8, 28, 12, 0);
    const read = async () =>
        (await fixture.messages("carol", mentioned.notification.id)).map((row) => [
            row.to.channel,
            row.status,
        ]);
    expect(await read()).toEqual([]);

    // revoke carol's access, which drops the activity from her home and empties her inbox
    await fixture.call(
        "alice",
        document.call("revoke", {
            ...fixture.scope,
            id: plan.id,
            relationshipId: relationship,
        }),
    );
    await fixture.simulation.idle();
    const revoked = (await fixture.inbox("carol")).entries;

    // send nothing once the quiet hours end, the delivery ending without the activity her home no longer has
    await fixture.reach(end);
    expect([
        revoked,
        fixture.clock.now(),
        fixture.pushes.requests.length,
        fixture.mails.sent.length,
        await read(),
    ]).toEqual([[], end, 0, 0, []]);

    // replicate the kept activity back once carol regains her share, unread, alerting nothing again
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.simulation.idle();
    const regained = (await fixture.inbox("carol")).entries;
    expect([
        regained.map((entry) => [entry.notification.id, entry.isUnread]),
        fixture.pushes.requests.length,
        fixture.mails.sent.map((mail) => mail.to),
    ]).toEqual([[[mentioned.notification.id, true]], 0, []]);
});

/** How long a relayed page may take on the world's clock before the read gives up. */
const RELAY_TIMEOUT = 5000;

test("replicate activities to the home", async () => {
    // mention alice on a document bob views
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "bob",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@alice, a question",
            mentions: [fixture.subject("alice")],
        }),
    );

    // read the first page of alice's activities as alice, then as bob
    const first = async (person: Subject) => {
        const feed = Shape.subscription(
            fixture.scope.spaceId,
            [{ shape: activityShape, keys: [{ recipient: fixture.subject("alice").id }] }],
            { target: "space-019f5530-8000-7000-8000-0000000000aa", subject: person },
        );
        const { environment } = fixture;
        const signal = environment.clock.timeout(RELAY_TIMEOUT);
        const pages = (await fixture.space.store()).source.relayed(
            { ...feed, revision: FOLLOWER_REVISION },
            subjectContext(person, fixture.scope.spaceId, { signal, environment }),
        );
        const read: Page[] = [];
        for await (const page of pages) {
            read.push(page);
            break;
        }

        return read.flatMap((page) =>
            page.changes.map((each) => [each.operation, each.row["recipientId"]]),
        );
    };
    expect([await first(fixture.subject("alice")), await first(fixture.subject("bob"))]).toEqual([
        [["insert", fixture.subject("alice").id]],
        [],
    ]);
});

test("encrypt emailed content", async () => {
    // give alice an email address, and let bob mention her on a document she views
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    const text = "@alice, the sealed question";
    await fixture.call(
        "bob",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text,
            mentions: [fixture.subject("alice")],
        }),
    );

    // email it once the delay passes
    await fixture.simulation.idle();
    await fixture.wait(16);

    // list where the text appears in alice's home beside the activity replica: the journal, the notifications' delivery state, and the messages' changes
    const { space: home } = await fixture.home("alice");
    const traces = {
        journal: await home.database.select().from(journal),
        notifications: await home.database.select().from(notification.table),
        log: (await home.database.log.read({ tables: [message.table], after: 0 })).changes,
    };
    const leaking = Object.entries(traces).flatMap(([name, rows]) =>
        JSON.stringify(rows).includes(text) ? [name] : [],
    );
    expect({
        leaking,
        sent: fixture.mails.sent.map((mail) => [mail.to, schema.string().parse(mail.text)]),
    }).toEqual({ leaking: [], sent: [["alice@example.test", `⁨${text}⁩`]] });
});

test("follow owned spaces", async () => {
    // list alice's home's follows of the fixture account's spaces and their activities
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("alice");
    const follows = async () => {
        await fixture.simulation.idle();
        const store = await home.store();
        const subscriptions = await present(
            store.subscriber,
            "the home's subscriber",
        ).subscriptions(store.database.snapshot());

        const listed = subscriptions
            .map((entry) => entry.subscription)
            .filter((page) => page.name.startsWith("follow:"))
            .flatMap((page) =>
                Object.entries(QueriesParameters.parse(page.parameters).queries ?? {}).map(
                    ([key, query]) => [key.split(":")[0], page.scope, query],
                ),
            )
            .filter(([shape]) => shape === "account-space" || shape === "activity");

        return sorted(listed);
    };
    const guest = await follows();

    // let the account's owner make alice an owner of the account too, its home served beside the space
    await fixture.serve(Account.home(fixture.space.account));
    await fixture.space.owner.client(objectPackage).relationship.create({
        scope: fixture.space.owner.id,
        requestId: RequestId.create(fixture.environment),
        object: account.reference(fixture.space.owner.id, fixture.space.account),
        relation: "owner",
        subject: fixture.subject("alice"),
    });
    const owner = await follows();

    // follow the space and her personal account's spaces as its guest, then the account's spaces and their activities as their owner
    const recipientId = fixture.subject("alice").id;
    const activities = (spaceId: string) => [
        "activity",
        spaceId,
        {
            object: "activity",
            package: activity.package.id,
            where: { recipient: { id: recipientId } },
        },
    ];
    const personal = Account.personal(recipientId);
    expect({ guest, owner }).toEqual({
        guest: sorted([accountSpaces(personal), activities(fixture.scope.spaceId)]),
        owner: sorted([
            accountSpaces(personal),
            accountSpaces(fixture.space.account),
            activities(Account.home(fixture.space.account)),
            activities(fixture.scope.spaceId),
        ]),
    });
});

/** Follow the spaces of an account, as the account-space query lists them. */
function accountSpaces(accountId: string): unknown[] {
    return [
        "account-space",
        Scope.universe.id,
        {
            object: "space",
            package: space.package.id,
            scopes: "every",
            where: { scope: accountId },
        },
    ];
}

/** Sort follows by their JSON, as the home lists them in no fixed order. */
function sorted(follows: readonly unknown[]): unknown[] {
    return follows.toSorted((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
}

test("record mentions", async () => {
    // share a document with bob, who mentions alice and himself in a remark
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "bob",
        document.call("remark", {
            ...scope,
            id: plan.id,
            text: "@alice, a question",
            mentions: [fixture.subject("alice"), fixture.subject("bob")],
        }),
    );

    // record one activity for alice alone, posted by bob
    expect(
        (await fixture.activities()).map((row) => [
            row.recipient,
            row.actor,
            row.name,
            row.reason,
            row.payload,
            row.count,
        ]),
    ).toEqual([
        [
            fixture.subject("alice"),
            fixture.subject("bob"),
            "mention",
            "mention",
            { author: "bob", excerpt: "@alice, a question" },
            1,
        ],
    ]);
});

test("deliver mentions", async () => {
    await using fixture = await TestNotification.open();

    // give bob a laptop, a phone and an email address, and share two documents with him
    const phone = await fixture.browser("bob", "/bob");
    const laptop = fixture.client("bob");
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    const draft = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Draft" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: draft.id,
            relation: "viewer",
            subject: fixture.subject("bob"),
        }),
    );

    // mention bob while he is away, badging his inbox and alerting his laptop and phone, the email waiting in its run
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@bob, tighten the intro",
            mentions: [fixture.subject("bob")],
        }),
    );
    await fixture.simulation.idle();
    const first = nth((await fixture.inbox("bob")).entries, 0);
    const home = fixture.homeScope("bob").spaceId;
    expect([
        (await fixture.inbox("bob")).unread(),
        (await fixture.messages("bob", first.notification.id)).map((row) => [
            row.to.channel,
            row.status,
        ]),
        JSON.parse(await decrypt(phone.browser, nth(fixture.pushes.requests, 0).body)),
        fixture.pushes.requests.map((request) => [
            request.urgency,
            request.ttl,
            request.topic.length,
        ]),
    ]).toEqual([
        1,
        [
            ["desktop", "sent"],
            ["push", "sent"],
        ],
        {
            notification: first.notification.id,
            scope: home,
            content: {
                title: "⁨alice⁩ mentioned you",
                body: "⁨@bob, tighten the intro⁩",
            },
            activity: { scope: fixture.scope.spaceId, id: first.activity.id },
            actions: [
                { name: "document.reply", title: "Reply", isDestructive: false, hasText: true },
            ],
        },
        [["normal", 86_400, 32]],
    ]);

    // mention bob again, alerting his laptop and his phone and holding the email 15 minutes
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: draft.id,
            text: "@bob, see the draft",
            mentions: [fixture.subject("bob")],
        }),
    );
    await fixture.simulation.idle();
    const second = present(
        (await fixture.inbox("bob")).entries.find(
            (entry) => entry.notification.id !== first.notification.id,
        ),
        "the second notification",
    );
    expect([
        (await fixture.inbox("bob")).unread(),
        fixture.pushes.requests.length,
        await fixture.messages("bob", second.notification.id),
    ]).toEqual([
        2,
        2,
        [
            { to: { channel: "desktop", client: laptop }, status: "sent", reason: null },
            {
                to: { channel: "push", client: phone.id, user: fixture.subject("bob").id },
                status: "sent",
                reason: null,
            },
        ],
    ]);

    // read the first, then email the second after 15 unread minutes and send the first no email
    await fixture.call(
        "bob",
        notification.call("read", {
            ...fixture.homeScope("bob"),
            id: first.notification.id,
        }),
    );
    const unread = (await fixture.inbox("bob")).unread();
    await fixture.wait(15);
    expect([
        unread,
        fixture.mails.sent.map((mail) => [mail.to, mail.subject, mail.text, typeof mail.key]),
        ...(await Promise.all(
            [first, second].map(async (entry) =>
                (await fixture.messages("bob", entry.notification.id)).map((row) => row.to.channel),
            ),
        )),
    ]).toEqual([
        1,
        [["bob@example.test", "⁨alice⁩ mentioned you", "⁨@bob, see the draft⁩", "string"]],
        ["desktop", "push"],
        ["desktop", "email", "push"],
    ]);

    // mark both read at once, clearing the badge
    const now = fixture.clock.now();
    const listed = (await fixture.inbox("bob")).entries.map(({ notification: row }) => row);
    const readMany = async (readAt: number) =>
        fixture.call(
            "bob",
            notification.call("readMany", {
                ...fixture.homeScope("bob"),
                items: listed.map(({ id, revision }) => ({ id, revision, readAt })),
            }),
        );
    await readMany(now);
    const inbox = await fixture.inbox("bob");
    expect([inbox.unread(), inbox.entries.map((entry) => entry.notification.readAt)]).toEqual([
        0,
        [now, now],
    ]);

    // refuse a read in the future, and a stale list that would mark them unread again
    expect([await refusal(readMany(now + 1)), await refusal(readMany(now - 1))]).toEqual([
        [
            "BAD_REQUEST",
            "READ_IN_FUTURE_INVALID",
            "read time is invalid: a notification cannot be read in the future",
        ],
        ["CONFLICT", "REVISION_CONFLICT", "cannot update notification: its revision changed"],
    ]);
});

test("notify mentioned readers only", async () => {
    // mention bob and dave on a document only bob views
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@bob @dave, a question",
            mentions: [fixture.subject("bob"), fixture.subject("dave")],
        }),
    );

    // expect bob's activity alone
    const recipients = (await fixture.activities()).map((row) => row.recipient.id);
    expect(recipients).toEqual([fixture.subject("bob").id]);
});

test("collect summaries", async () => {
    await using fixture = await TestNotification.open();

    // let erin in Vienna, where it is noon, take changes in the summary going out at 08:00 and 18:00 by email
    await fixture.contact("erin", { timeZone: "Europe/Vienna" });
    await fixture.set("erin", preferences, {
        [Preference.key(change.reference)]: {
            channels: ["desktop", "push", "email"],
            delivery: "summary",
        },
    });

    // subscribe erin to two documents bob edits
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    const draft = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Draft" }),
    );
    for (const edited of [plan, draft]) {
        await fixture.call(
            "alice",
            document.call("grant", {
                ...fixture.scope,
                id: edited.id,
                relation: "viewer",
                subject: fixture.subject("erin"),
            }),
        );
        await fixture.call(
            "alice",
            document.call("grant", {
                ...fixture.scope,
                id: edited.id,
                relation: "editor",
                subject: fixture.subject("bob"),
            }),
        );
        await fixture.call(
            "erin",
            subscription.call("create", { ...fixture.scope, ...documentParent(edited.id) }),
        );
    }

    // change the plan twice and the draft once and defer each email to the summary at 16:00 UTC
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Rewrote the intro" }),
    );
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Added a timeline" }),
    );
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: draft.id, summary: "Fixed a typo" }),
    );
    await fixture.simulation.idle();
    const threads = new Map(
        (await fixture.inbox("erin")).entries.map((entry) => [
            entry.activity.thread,
            entry.notification.id,
        ]),
    );
    const planned = found(threads, plan.id);
    const drafted = found(threads, draft.id);
    const evening = Date.UTC(2026, 8, 28, 16, 0);
    const read = async (id: string) =>
        (await fixture.messages("erin", id)).map((row) => [row.to.channel, row.status]);
    expect([await read(planned), await read(drafted)]).toEqual([[], []]);

    // read the draft's change, then send one summary of the rest at 18:00 in Vienna
    await fixture.call(
        "erin",
        notification.call("read", { ...fixture.homeScope("erin"), id: drafted }),
    );
    await fixture.wait((evening - fixture.clock.now()) / 60_000);
    await fixture.simulation.idle();
    const settled = async (id: string) =>
        (await fixture.messages("erin", id)).map((row) => [row.status, row.reason]);
    expect([
        fixture.mails.sent.map((mail) => [mail.to, mail.subject, mail.text]),
        await settled(planned),
        await settled(drafted),
    ]).toEqual([[["erin@example.test", "Scheduled summary", "2 changes"]], [["sent", null]], []]);
});

test("translate emails and summaries", async () => {
    await using fixture = await TestNotification.open();

    // let erin read Austrian German and receive email, her home running, subscribed to a document bob edits
    await fixture.home("erin");
    await fixture.contact("erin", { locale: "de-AT" });
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "viewer",
            subject: fixture.subject("erin"),
        }),
    );
    await fixture.call(
        "alice",
        document.call("grant", {
            ...fixture.scope,
            id: plan.id,
            relation: "editor",
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.call(
        "erin",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );

    // change the plan, emailing erin once the email delay passes
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Rewrote the intro" }),
    );
    await fixture.simulation.idle();
    await fixture.wait(16);

    // take later changes in the summary, and change the plan again for the summary at 18:00 UTC
    await fixture.set("erin", preferences, {
        [Preference.key(change.reference)]: {
            channels: ["desktop", "push", "email"],
            delivery: "summary",
        },
    });
    await fixture.call(
        "bob",
        document.call("edit", { ...fixture.scope, id: plan.id, summary: "Added a timeline" }),
    );
    await fixture.simulation.idle();
    await fixture.wait((Date.UTC(2026, 8, 28, 18, 0) - fixture.clock.now()) / 60_000);
    await fixture.simulation.idle();
    expect([
        (await fixture.inbox("erin")).entries.length,
        fixture.mails.sent.map((mail) => [mail.subject, mail.text]),
    ]).toEqual([
        2,
        [
            ["Dokument geändert", "\u2068Rewrote the intro\u2069"],
            ["Geplante Zusammenfassung", "1 Änderung"],
        ],
    ]);
});
