import { Role } from "@destack/access";
import { space } from "@destack/account/object";
import objectPackage from "@destack/object/package";
import { Identifier, nth, present, schema } from "@destack/schema";
import { expect, test, refusal } from "@destack/test";
import { notification, subscription, notice, Notification } from "../object/index.ts";
import { document, documentParent, release, remark, edit } from "../test/notes.ts";
import { TestNotification } from "../test/notification.ts";
import { eq, Table } from "@destack/db";
import { message, SENT_CONDITION } from "@destack/message/object";
import { deliveries, Delivery, quietHours } from "../setting/index.ts";
import { share } from "../object/index.ts";
import { Subject } from "@destack/sync";
import { receipt, relationship, revision } from "@destack/object";

/** A pause past the documents' ten-minute revision session, so the next edit starts a revision. */
const SESSION_GAP = 11 * 60_000;

test("coalesce notifications", async () => {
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
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.EDITOR,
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
        document.call("update", { ...fixture.scope, id: plan.id, state: "publishing" }),
    );
    await fixture.simulation.idle();
    const status = nth((await fixture.inbox("alice")).entries, 0);
    await fixture.call(
        "alice",
        receipt.call("create", {
            scope: fixture.homeScope("alice").spaceId,
            object: status.notice.parent,
        }),
    );
    await fixture.wait(1);
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, state: "failed" }),
    );
    await fixture.simulation.idle();

    // show it unread again, its read marker older than the new occurrence, emailing nothing by preference
    const replaced = nth((await fixture.inbox("alice")).entries, 0);
    expect([
        replaced.notification.id === status.notification.id,
        [
            replaced.notice.change,
            replaced.notice.count,
            replaced.isUnread,
            replaced.notice.occurredAt === fixture.clock.now(),
        ],
        (await fixture.messages("alice", replaced.notification.id)).map((row) => [
            row.to.channel,
            row.status,
            row.reason,
        ]),
    ]).toEqual([true, [{ title: "Launch plan", text: "" }, 1, true, true], []]);

    // collapse a burst into one notice
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, title: "First" }),
    );
    await fixture.simulation.idle();
    await fixture.wait(5);
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Second" }),
    );
    await fixture.simulation.idle();
    await fixture.wait(5);
    await fixture.call(
        "carol",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Third" }),
    );
    await fixture.simulation.idle();
    await fixture.wait(6);
    await fixture.call(
        "bob",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Fourth" }),
    );
    await fixture.simulation.idle();
    const shared = [
        "share",
        { title: "Launch plan", text: "" },
        1,
        "share",
        fixture.subject("alice").id,
    ];
    expect([
        (await fixture.inbox("alice")).unread(),
        (await fixture.notices()).map((row) => [
            row.name,
            row.change,
            row.count,
            row.reason,
            row.actor?.id,
        ]),
    ]).toEqual([
        1,
        [
            // notify alice of each change, by its last editor
            ["status", { title: "Second", text: "" }, 1, "author", fixture.subject("bob").id],
            ["edit", { title: "Fourth", text: "" }, 2, "author", fixture.subject("bob").id],
            // notify bob and carol
            shared,
            [
                "edit",
                { title: "Fourth", text: "" },
                1,
                "participating",
                fixture.subject("carol").id,
            ],
            shared,
            ["edit", { title: "Fourth", text: "" }, 1, "participating", fixture.subject("bob").id],
        ],
    ]);
});

test("plan notifications", async () => {
    // open bob's home, mention him once and plan his notification
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("bob");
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
    await fixture.call("alice", remark(fixture.scope, plan.id, ", look", [fixture.subject("bob")]));
    await fixture.simulation.idle();
    const [mentioned] = await home.database
        .select()
        .from(notice.table)
        .where(eq(notice.table.name, "mention"));
    const { id, occurredAt } = present(mentioned, "bob's mention notice");
    const table = notification.table;
    const planned = async () =>
        (
            await home.database
                .select({ plannedAt: table.plannedAt })
                .from(table)
                .where(eq(table.noticeId, id))
        ).map((row) => row.plannedAt);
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
        async (transaction) =>
            await transaction
                .update(table)
                .set({ plannedAt: occurredAt - 1 })
                .where(eq(table.noticeId, id)),
    );
    await occur(occurredAt + 1);
    const stale = await planned();
    await home.database.transaction(
        async (transaction) => await transaction.delete(table).where(eq(table.noticeId, id)),
    );
    await occur(occurredAt + 2);
    const missing = await planned();
    expect({ first, stale, missing }).toEqual({
        first: [occurredAt],
        stale: [occurredAt + 1],
        missing: [occurredAt + 2],
    });
});

test("notify readers a page at a time", async () => {
    await using fixture = await TestNotification.open({ batch: 2 });
    const { scope } = fixture;

    // share a document with four viewers
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan", body: [] }),
    );
    for (const viewer of ["bob", "carol", "dave", "erin"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(scope.spaceId, plan.id),
                role: Role.VIEWER,
                subject: fixture.subject(viewer),
            }),
        );
    }

    // publish it and notify every reader but its author
    await fixture.call(
        "alice",
        document.call("update", { ...scope, id: plan.id, state: "published" }),
    );
    await fixture.simulation.idle();
    const released = (await fixture.notices()).filter((row) => release.is(row));
    expect(
        byRecipient(released.map((row) => [Subject.key(row.recipient), row.reason, row.count])),
    ).toEqual(
        byRecipient([
            [Subject.key(fixture.space.owner.subject), "subscribed", 1],
            ...(["bob", "carol", "dave", "erin"] as const).map((person) => [
                Subject.key(fixture.subject(person)),
                "subscribed",
                1,
            ]),
        ]),
    );
});

test("notify by subscription reason", async () => {
    await using fixture = await TestNotification.open();
    const { scope } = fixture;

    // subscribe bob, carol and dave
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan", body: [] }),
    );
    for (const viewer of ["bob", "carol", "dave"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(scope.spaceId, plan.id),
                role: Role.VIEWER,
                subject: fixture.subject(viewer),
            }),
        );
    }
    await fixture.call("alice", remark(scope, plan.id, ", a look?", [fixture.subject("bob")]));
    await fixture.reach(fixture.clock.now() + SESSION_GAP);
    await fixture.call(
        "carol",
        subscription.call("create", { ...scope, ...documentParent(plan.id) }),
    );
    await fixture.call(
        "dave",
        subscription.call("create", { ...scope, ...documentParent(plan.id), level: "ignored" }),
    );

    // rename the document and notify its participants
    await fixture.call(
        "alice",
        document.call("update", { ...scope, id: plan.id, title: "Launch" }),
    );
    await fixture.simulation.idle();
    const renamed = (await fixture.notices()).filter((row) => edit.is(row));
    expect(byRecipient(renamed.map((row) => [Subject.key(row.recipient), row.reason]))).toEqual(
        byRecipient([
            [Subject.key(fixture.subject("bob")), "mention"],
            [Subject.key(fixture.subject("carol")), "subscribed"],
        ]),
    );
});

test("tell nobody of a restore", async () => {
    // subscribe bob to a document that carol can read
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan", body: [] }),
    );
    for (const viewer of ["bob", "carol"] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(scope.spaceId, plan.id),
                role: Role.VIEWER,
                subject: fixture.subject(viewer),
            }),
        );
    }
    await fixture.call(
        "bob",
        subscription.call("create", { ...scope, ...documentParent(plan.id) }),
    );
    await fixture.simulation.idle();

    // record a change by carol, as a restore writes it for each object
    const { table } = revision;
    const { database } = fixture.space;
    const [first] = await database.select().from(table).where(eq(table.parentId, plan.id));
    const record = async (kind: "restore" | "revert") => {
        const now = fixture.clock.now();
        await database.transaction(async (transaction) => {
            await transaction.insert(table).values({
                ...present(first, "the first revision"),
                id: Identifier.create("revision", fixture.space.environment),
                callerId: fixture.subject("carol").id,
                kind,
                createdAt: now,
                updatedAt: now,
            });
        });
        await fixture.simulation.idle();
        const told = (await fixture.notices()).filter((row) => edit.is(row));

        return {
            told: told.map((row) => row.recipient.id),
            subscribed: (await fixture.subscriptions()).map((row) => row.owner.id),
        };
    };
    const [alice, bob, carol] = (["alice", "bob", "carol"] as const).map(
        (person) => fixture.subject(person).id,
    );

    // tell bob of a person's revert alone, which subscribes carol
    expect({ restore: await record("restore"), revert: await record("revert") }).toEqual({
        restore: { told: [], subscribed: [alice, bob] },
        revert: { told: [alice, bob], subscribed: [alice, bob, carol] },
    });
});

/** Order rows by their first column, a recipient's key, as signed-in people's keys vary by run. */
function byRecipient(rows: readonly (readonly unknown[])[]): readonly (readonly unknown[])[] {
    return rows.toSorted((left, right) => String(left[0]).localeCompare(String(right[0])));
}

test("leave out notifications turned off", async () => {
    await using fixture = await TestNotification.open();

    // turn off the shares and changes for bob, and the changes for carol
    const changes = Delivery.choose([], edit.reference, "off");
    await fixture.set("bob", deliveries, Delivery.choose(changes, share.reference, "off"));
    await fixture.set("carol", deliveries, changes);

    // let all three follow a document they read, then rename it
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const people = ["bob", "carol", "dave"] as const;
    for (const person of people) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(fixture.scope.spaceId, plan.id),
                role: Role.VIEWER,
                subject: fixture.subject(person),
            }),
        );
        await fixture.call(
            person,
            subscription.call("create", { ...fixture.scope, ...documentParent(plan.id) }),
        );
    }
    await fixture.call(
        "alice",
        document.call("update", { ...fixture.scope, id: plan.id, title: "Launch" }),
    );
    await fixture.simulation.idle();

    // expect the change in dave's inbox alone
    const names = await Promise.all(
        people.map(async (person) =>
            (await fixture.inbox(person)).entries.map((entry) => entry.notice.name).toSorted(),
        ),
    );
    expect(names).toEqual([[], ["share"], ["edit", "share"]]);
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
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.call(
        "alice",
        remark(fixture.scope, plan.id, ", a question", [fixture.subject("carol")]),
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
                              reason: row.conditions[SENT_CONDITION]?.reason ?? null,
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

test("hide a person's notifications from the editors of their home", async () => {
    // share a document with bob, and bob's home with carol
    await using fixture = await TestNotification.open();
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
    // let carol edit bob's home, then list bob's notifications as each
    const home = await fixture.home("bob");
    const scope = fixture.homeScope("bob");
    await home.space.owner.client(objectPackage).relationship.create({
        object: space.reference(home.space.account, home.space.id),
        role: Role.EDITOR,
        subject: fixture.subject("carol"),
    });
    await fixture.simulation.idle();
    const list = async (person: "bob" | "carol") =>
        schema
            .looseObject({ items: schema.array(schema.unknown()) })
            .parse(
                await home.space
                    .person(fixture.people[person])
                    .call(notification.call("list", scope)),
            ).items.length;
    expect({ bob: await list("bob"), carol: await list("carol") }).toEqual({ bob: 1, carol: 0 });
});
