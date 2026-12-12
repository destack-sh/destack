import { nth, present, schema, found } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { notification, subscription, notice, Notification } from "../object/index.ts";
import { document, documentParent, review, change, mention } from "../test/notes.ts";
import { TestNotification, type Person } from "../test/notification.ts";
import { eq, Table } from "@destack/db";
import { message, SEND_CONDITION } from "@destack/message/object";
import { allowed, delivery, off, quietHours, quietUntil } from "../setting/index.ts";
import { Subject, type Page, Scope } from "@destack/sync";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import { QUERIES_PUBLICATION, QueriesParameters, Shape } from "@destack/object";
import { auditedCalls } from "@destack/object/test";
import objectPackage from "@destack/object/package";
import { Account, account, space } from "@destack/account/object";
import { subjectContext } from "@destack/object/test";
import { decrypt } from "@destack/message/test";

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
            replaced.notice.payload,
            replaced.notice.count,
            replaced.isUnread,
            replaced.notice.occurredAt === fixture.clock.now(),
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
        (await fixture.notices()).map((row) => [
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
    const [mentioned] = await home.database.select().from(notice.table);
    const { id, occurredAt } = present(mentioned, "bob's notice");
    const table = notification.table;
    const planned = async () =>
        (await home.database.select({ plannedAt: table.plannedAt }).from(table)).map(
            (row) => row.plannedAt,
        );
    const occur = async (at: number) => {
        await home.database.transaction(
            async (transaction) =>
                await transaction
                    .update(notice.table)
                    .set({ occurredAt: at })
                    .where(eq(notice.table.id, id)),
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

test("expand announcements", async () => {
    await using fixture = await TestNotification.open({ batch: 2 });
    const { scope } = fixture;
    const states = async () =>
        byRecipient(
            (await fixture.notices()).map((row) => [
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
    const announced = (await fixture.notices()).filter((row) => row.name === "change");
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

test("leave out notifications turned off", async () => {
    await using fixture = await TestNotification.open();

    // turn off the notes package for bob, mentions for carol, and nothing for dave
    const packageId = mention.reference.packageId;
    await fixture.set("bob", allowed, false, { package: packageId });
    await fixture.set("carol", off, [mention.reference]);

    // mention all three in a document they can read
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan" }),
    );
    const people = ["bob", "carol", "dave"] as const;
    for (const person of people) {
        await fixture.call(
            "alice",
            document.call("grant", {
                ...fixture.scope,
                id: plan.id,
                relation: "viewer",
                subject: fixture.subject(person),
            }),
        );
    }
    await fixture.call(
        "alice",
        document.call("remark", {
            ...fixture.scope,
            id: plan.id,
            text: "@bob @carol @dave, a question",
            mentions: people.map((person) => fixture.subject(person)),
        }),
    );
    await fixture.simulation.idle();

    // expect only dave's inbox to hold the mention
    const counts = await Promise.all(
        people.map(async (person) => (await fixture.inbox(person)).entries.length),
    );
    expect(counts).toEqual([0, 0, 1]);
});

test("defer through quiet hours", async () => {
    await using fixture = await TestNotification.open();

    // give carol a laptop, the client she signed in on, a studio desktop, and quiet hours from 11:00 to 14:00 in Zurich on Mondays, now noon there
    const laptop = fixture.client("carol");
    const studio = await fixture.desktop("carol");
    await fixture.contact("carol", { timeZone: "Europe/Zurich" });
    await fixture.set("carol", quietHours, [{ days: [1], from: "11:00", to: "14:00" }]);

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
                              reason: row.conditions[SEND_CONDITION]?.reason ?? null,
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
            [phone.id, "sent", "Synced"],
        ].toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
    });
});

test("push review requests", async () => {
    await using fixture = await TestNotification.open();

    // give bob a phone and quiet hours for the next two hours, and let him subscribe to a document he edits
    await fixture.browser("bob", "/bob");
    const end = fixture.clock.now() + 120 * 60_000;
    await fixture.set("bob", quietUntil, end);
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
    const request = entries.find((entry) => review.is(entry.notice));
    const changeEntry = entries.find((entry) => !review.is(entry.notice));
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

    // approve on the notice in the document's space, then read the notification in the home
    const refused = await refusal(
        fixture.call(
            "bob",
            notice.call("act", {
                ...fixture.scope,
                id: request.notice.id,
                action: "document.approve",
                text: "looks good",
            }),
        ),
    );
    expect(refused).toEqual([
        "BAD_REQUEST",
        "TEXT_INVALID",
        "action 'document.approve' of 'review' is invalid: takes text exactly when it declares text",
    ]);
    await fixture.call(
        "bob",
        notice.call("act", {
            ...fixture.scope,
            id: request.notice.id,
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

    // snooze the change past the quiet hours, off the badge and the phone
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

    // give carol a phone and quiet hours from 11:00 to 14:00 in Zurich on Mondays, now noon there
    await fixture.contact("carol", { timeZone: "Europe/Zurich" });
    await fixture.browser("carol", "/carol");
    await fixture.set("carol", quietHours, [{ days: [1], from: "11:00", to: "14:00" }]);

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

    // revoke carol's access, which drops the notice from her home and empties her inbox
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

    // send nothing once the quiet hours end, the delivery ending without the notice her home no longer has
    await fixture.reach(end);
    expect([
        revoked,
        fixture.clock.now(),
        fixture.pushes.requests.length,
        fixture.mails.sent.length,
        await read(),
    ]).toEqual([[], end, 0, 0, []]);

    // replicate the kept notice back once carol regains her share, unread, alerting nothing again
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

test("record and replicate mentions", async () => {
    // share a document with bob, who mentions alice and himself, then alice mentions bob and dave, who cannot read it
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
    const remark = (person: Person, text: string, mentioned: readonly Person[]) =>
        fixture.call(
            person,
            document.call("remark", {
                ...fixture.scope,
                id: plan.id,
                text,
                mentions: mentioned.map((name) => fixture.subject(name)),
            }),
        );
    await remark("bob", "@alice, a question", ["alice", "bob"]);
    await remark("alice", "@bob @dave, a question", ["bob", "dave"]);

    // read the first page of alice's notices as alice, then as bob
    const first = async (person: Subject) => {
        const recipient = fixture.subject("alice").id;
        const feed = Shape.subscription(
            [
                {
                    scope: fixture.scope.spaceId,
                    queries: [notice.query({ where: { recipient: { id: recipient } } })],
                    subject: person,
                },
            ],
            [notice],
            { target: "space-019f5530-8000-7000-8000-0000000000aa" },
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

    expect({
        notices: (await fixture.notices()).map((row) => [
            row.recipient,
            row.actor,
            row.name,
            row.reason,
            row.payload,
            row.count,
        ]),
        replicated: [await first(fixture.subject("alice")), await first(fixture.subject("bob"))],
    }).toEqual({
        // record one notice per mentioned reader, none for the author nor for dave
        notices: [
            [
                fixture.subject("alice"),
                fixture.subject("bob"),
                "mention",
                "mention",
                { author: "bob", excerpt: "@alice, a question" },
                1,
            ],
            [
                fixture.subject("bob"),
                fixture.subject("alice"),
                "mention",
                "mention",
                { author: "alice", excerpt: "@bob @dave, a question" },
                1,
            ],
        ],
        // replicate alice's notices to alice alone
        replicated: [[["insert", fixture.subject("alice").id]], []],
    });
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

    // list where the text appears in alice's home
    const { space: home } = await fixture.home("alice");
    const traces = {
        calls: await auditedCalls(home.database),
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
    // list alice's home's follows of the fixture account's spaces and their notices, decided for her
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("alice");
    const recipientId = fixture.subject("alice").id;
    const follows = async () => {
        await fixture.simulation.idle();
        const store = await home.store();
        const subscriptions = await present(
            store.subscriber,
            "the home's subscriber",
        ).subscriptions(store.database.snapshot());

        const listed = subscriptions
            .map((entry) => entry.subscription)
            .filter(
                (page) =>
                    page.publication === QUERIES_PUBLICATION && page.subject?.id === recipientId,
            )
            .flatMap((page) =>
                Object.values(QueriesParameters.parse(page.parameters).queries ?? {})
                    .filter((query) => query.object === "space" || query.object === "notice")
                    .map((query) => [page.scope, query]),
            );

        return sorted(listed);
    };
    const guest = await follows();

    // let the account's owner make alice an owner of the account too, its home served beside the space
    await fixture.serve(Account.home(fixture.space.account));
    await fixture.space.owner.client(objectPackage).relationship.create({
        scope: fixture.space.owner.id,
        object: account.reference(fixture.space.owner.id, fixture.space.account),
        relation: "owner",
        subject: fixture.subject("alice"),
    });
    const owner = await follows();

    // follow the space and her personal account's spaces as its guest, then the account's spaces and their notices as their owner
    const notices = (spaceId: string) => [
        spaceId,
        {
            object: "notice",
            package: notice.package.id,
            where: { recipient: { id: recipientId } },
        },
    ];
    const personal = Account.personal(recipientId);
    expect({ guest, owner }).toEqual({
        guest: sorted([accountSpaces(personal), notices(fixture.scope.spaceId)]),
        owner: sorted([
            accountSpaces(personal),
            accountSpaces(fixture.space.account),
            notices(Account.home(fixture.space.account)),
            notices(fixture.scope.spaceId),
        ]),
    });
});

/** Follow the spaces of an account at the universe. */
function accountSpaces(accountId: string): unknown[] {
    return [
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
            notice: { scope: fixture.scope.spaceId, id: first.notice.id },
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
                reason: "Synced",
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

test("collect summaries", async () => {
    await using fixture = await TestNotification.open();

    // let erin in Zurich, where it is noon, take the notes' notifications in the summary at 08:00 and 18:00 by email
    await fixture.contact("erin", { timeZone: "Europe/Zurich" });
    await fixture.set("erin", delivery, "summary", { package: change.reference.packageId });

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
            entry.notice.thread,
            entry.notification.id,
        ]),
    );
    const planned = found(threads, plan.id);
    const drafted = found(threads, draft.id);
    const evening = Date.UTC(2026, 8, 28, 16, 0);
    const read = async (id: string) =>
        (await fixture.messages("erin", id)).map((row) => [row.to.channel, row.status]);
    expect([await read(planned), await read(drafted)]).toEqual([[], []]);

    // read the draft's change, then send one summary of the rest at 18:00 in Zurich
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
    ]).toEqual([
        [["erin@example.test", "Scheduled summary", "2 changes"]],
        [["sent", "Synced"]],
        [],
    ]);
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

    // take the notes' later notifications in the summary, and change the plan again for 18:00 UTC
    await fixture.set("erin", delivery, "summary", { package: change.reference.packageId });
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
