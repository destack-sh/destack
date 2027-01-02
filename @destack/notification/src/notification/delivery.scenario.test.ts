import { Role } from "@destack/access";
import { present, schema, found, nth } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { notification, subscription, notice, share } from "../object/index.ts";
import { document, documentParent, remark, review, edit } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";
import { message } from "@destack/message/object";
import { deliveries, Delivery } from "../setting/index.ts";
import { receipt, relationship } from "@destack/object";
import objectPackage from "@destack/object/package";
import { auditedCalls } from "@destack/object/test";

/** A pause past the documents' ten-minute revision session, so the next edit starts a revision. */
const SESSION_GAP = 11 * 60_000;

/** Write the text of an email in German. */
function letter(...paragraphs: readonly string[]): string {
    return TestNotification.letter(paragraphs, "Benachrichtigungseinstellungen");
}

test("push to phones", async () => {
    await using fixture = await TestNotification.open();

    // share a document with bob
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // give bob an old and a new phone
    const old = await fixture.browser("bob", "/bob-old");
    const phone = await fixture.browser("bob", "/bob-new");
    fixture.pushes.gone.add(old.url);

    // mention bob on the document
    await fixture.call(
        "alice",
        remark(fixture.scope, plan.id, ", a question", [fixture.subject("bob")]),
    );
    await fixture.simulation.idle();

    // send one push to each phone, failing the old phone's as gone
    const mentioned = present(
        (await fixture.inbox("bob")).entries.find((entry) => entry.notice.name === "mention"),
        "bob's mention",
    );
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

    // share a document with bob
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();
    await fixture.call(
        "bob",
        receipt.call("create", {
            scope: fixture.homeScope("bob").spaceId,
            object: document.reference(fixture.scope.spaceId, plan.id),
        }),
    );
    await fixture.wait(1);

    // give bob a phone, and let him be busy for two hours
    await fixture.browser("bob", "/bob");
    const end = fixture.clock.now() + 120 * 60_000;
    const { space: home, caller } = await fixture.home("bob");
    await caller
        .client(objectPackage)
        .availability.set({ scope: home.id, kind: "busy", until: end });
    await fixture.call(
        "bob",
        subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
    );

    // ask bob for approval and change the document, alerting his phone only for the time-sensitive request
    await fixture.call(
        "alice",
        document.call("update", {
            ...fixture.scope,
            id: plan.id,
            reviewer: fixture.subject("bob"),
        }),
    );
    await fixture.reach(fixture.clock.now() + SESSION_GAP);
    await fixture.call(
        "alice",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Rewrote the intro" }),
    );
    await fixture.simulation.idle();
    const inbox = await fixture.inbox("bob");
    const { entries } = inbox;
    const request = entries.find((entry) => review.is(entry.notice));
    const changeEntry = entries.find((entry) => entry.notice.name === "edit");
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
        inbox.unread({ levels: ["timeSensitive", "critical"] }),
        fixture.pushes.requests.map((pushed) => [pushed.urgency, pushed.topic]),
        await sent(),
    ]).toEqual([1, 1, [["high", topic]], []]);

    // approve on the notice in the document's space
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
    await fixture.simulation.idle();
    expect([
        (await fixture.call("bob", document.call("get", { ...fixture.scope, id: plan.id })))
            .approvedBy,
        (await fixture.inbox("bob")).unread(),
    ]).toEqual([fixture.subject("bob"), 1]);

    // hold back the change until quiet hours end, and leave the badge and phone quiet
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
    expect([snoozed, fixture.pushes.requests.length, await sent()]).toEqual([1, 1, []]);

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

test("encrypt emailed content", async () => {
    // give alice an email address, and let bob mention her on a document she views
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.EDITOR,
            subject: fixture.subject("bob"),
        }),
    );
    const text = " the sealed question";
    await fixture.call("bob", remark(fixture.scope, plan.id, text, [fixture.subject("alice")]));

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
        sent: fixture.mails.sent
            .filter((mail) => mail.to === "alice@example.test")
            .map((mail) => [mail.to, schema.string().parse(mail.text)]),
    }).toEqual({
        leaking: [],
        sent: [
            [
                "alice@example.test",
                TestNotification.letter([
                    "bob mentioned you in space",
                    "Launch plan",
                    `@alice${text}`,
                    `Open:\n${TestNotification.link(document.reference(fixture.scope.spaceId, plan.id))}`,
                ]),
            ],
        ],
    });
});

test("collect summaries", async () => {
    await using fixture = await TestNotification.open();

    // send erin the shares and edits in an email summary at 08:00 and 18:00 Zurich time
    await fixture.contact("erin", { timeZone: "Europe/Zurich" });
    const shares = Delivery.choose([], share.reference, "summary");
    await fixture.set("erin", deliveries, Delivery.choose(shares, edit.reference, "summary"));

    // subscribe erin to two documents bob edits
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const draft = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Draft", body: [] }),
    );
    for (const edited of [plan, draft]) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(fixture.scope.spaceId, edited.id),
                role: Role.VIEWER,
                subject: fixture.subject("erin"),
            }),
        );
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(fixture.scope.spaceId, edited.id),
                role: Role.EDITOR,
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
        document.call("update", { ...fixture.scope, id: plan.id, title: "Rewrote the intro" }),
    );
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Added a timeline" }),
    );
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: draft.id, title: "Fixed a typo" }),
    );
    await fixture.simulation.idle();
    const { entries } = await fixture.inbox("erin");
    const changes = entries.filter((entry) => entry.notice.name === "edit");
    const threads = new Map(changes.map((entry) => [entry.notice.thread, entry.notification.id]));
    const shared = present(
        entries.find(
            (entry) => entry.notice.name === "share" && entry.notice.parent.id === plan.id,
        ),
        "the share of the plan",
    ).notification.id;
    const planned = found(threads, plan.id);
    const drafted = found(threads, draft.id);
    const evening = Date.UTC(2026, 8, 28, 16, 0);
    const read = async (id: string) =>
        (await fixture.messages("erin", id)).map((row) => [row.to.channel, row.status]);
    expect([await read(planned), await read(drafted)]).toEqual([[], []]);

    // read the draft's change, then send one summary of the rest at 18:00 in Zurich
    await fixture.call(
        "erin",
        receipt.call("create", {
            scope: fixture.homeScope("erin").spaceId,
            object: present(
                changes.find((entry) => entry.notice.thread === draft.id),
                "the draft's notification",
            ).notice.parent,
        }),
    );
    await fixture.wait((evening - fixture.clock.now()) / 60_000);
    await fixture.simulation.idle();
    const settled = async (id: string) =>
        (await fixture.messages("erin", id)).map((row) => [row.status, row.reason]);
    expect([
        fixture.mails.sent
            .filter((mail) => mail.to === "erin@example.test")
            .map((mail) => [mail.to, mail.subject, mail.text]),
        await settled(shared),
        await settled(planned),
        await settled(drafted),
    ]).toEqual([
        [
            [
                "erin@example.test",
                "2 notifications",
                TestNotification.letter([
                    "2 notifications",
                    [
                        "Launch plan",
                        "alice shared this with you · 1 more",
                        TestNotification.link(document.reference(fixture.scope.spaceId, plan.id)),
                    ].join("\n"),
                    `Open inbox:\n${TestNotification.link(
                        notification.reference(fixture.homeScope("erin").spaceId, shared),
                    )}`,
                ]),
            ],
        ],
        [["sent", "Synced"]],
        [],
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
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("erin"),
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.EDITOR,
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
        document.call("update", { ...fixture.scope, id: plan.id, title: "Rewrote the intro" }),
    );
    await fixture.simulation.idle();
    await fixture.wait(16);

    // take the later edits in the summary, and change the plan again for 18:00 UTC
    await fixture.set("erin", deliveries, Delivery.choose([], edit.reference, "summary"));
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Added a timeline" }),
    );
    await fixture.simulation.idle();
    await fixture.wait((Date.UTC(2026, 8, 28, 18, 0) - fixture.clock.now()) / 60_000);
    await fixture.simulation.idle();
    const { entries } = await fixture.inbox("erin");
    const latest = nth(
        entries.toSorted((left, right) => right.notice.occurredAt - left.notice.occurredAt),
        0,
    );
    const open = TestNotification.link(document.reference(fixture.scope.spaceId, plan.id));
    expect([
        entries.length,
        fixture.mails.sent
            .filter((mail) => mail.to === "erin@example.test")
            .map((mail) => [mail.subject, mail.text]),
    ]).toEqual([
        3,
        [
            // NOTE #Broken: lines stay English, test builds lack engine catalogs (NOTICE-LINE-CATALOGS)
            [
                "Launch plan · alice hat das mit dir geteilt",
                letter(
                    "alice hat das mit dir geteilt in space",
                    "Launch plan",
                    "Du kannst ansehen",
                    `Öffnen:\n${open}`,
                ),
            ],
            [
                "Rewrote the intro · Dokument geändert",
                letter(
                    "Dokument geändert in space",
                    "Rewrote the intro",
                    "Edited document",
                    `Öffnen:\n${open}`,
                ),
            ],
            [
                "1 Benachrichtigung",
                letter(
                    "1 Benachrichtigung",
                    `Added a timeline\nDokument geändert\n${open}`,
                    `Inbox öffnen:\n${TestNotification.link(
                        notification.reference(
                            fixture.homeScope("erin").spaceId,
                            latest.notification.id,
                        ),
                    )}`,
                ),
            ],
        ],
    ]);

    // ask erin for approval, whose reply field is in her language too
    await fixture.call(
        "alice",
        document.call("update", {
            ...fixture.scope,
            id: plan.id,
            reviewer: fixture.subject("erin"),
        }),
    );
    await fixture.simulation.idle();
    const asked = (await fixture.noticesOf("erin")).find((row) => review.is(row));
    expect(asked?.actions.map((action) => action.text)).toEqual([
        undefined,
        { placeholder: "Antwort schreiben", button: "Senden" },
    ]);
});
