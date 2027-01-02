import { eq } from "@destack/db";
import { Contact, Role } from "@destack/access";
import { nth, present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { NotificationContent } from "./content.ts";
import { notice } from "../object/index.ts";
import { document, remark } from "../test/notes.ts";
import { TestNotification, type Person } from "../test/notification.ts";
import { quietHours } from "../setting/index.ts";
import { type Page, RequestId, Scope, Subject } from "@destack/sync";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import {
    EVERY_SCOPE,
    DURABLE_PUBLICATION,
    DurableParameters,
    receipt,
    Shape,
    relationship,
    role,
    TITLE_LINE,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { Account, account, group, space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { subjectContext } from "@destack/object/test";
import { decrypt } from "@destack/message/test";

/** The simulated time of two notice retries, after one and two seconds. */
const RETRY_WAIT = 4_000;

test("follow access changes", async () => {
    await using fixture = await TestNotification.open();

    // give carol a phone and quiet hours from 11:00 to 14:00 in Zurich on Mondays, now noon there
    await fixture.contact("carol", { timeZone: "Europe/Zurich" });
    await fixture.browser("carol", "/carol");
    await fixture.set("carol", quietHours, [{ days: [1], from: "11:00", to: "14:00" }]);

    // mention carol on a document she views and schedule the alerts for the end of her quiet hours at 12:00 UTC
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const { id: shared } = await fixture.call(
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
    const mentioned = present(
        (await fixture.inbox("carol")).entries.find((entry) => entry.notice.name === "mention"),
        "carol's mention",
    );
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
        relationship.call("delete", { scope: fixture.scope.spaceId, id: shared }),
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

    // expect the kept notices and one new share notice
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.simulation.idle();
    const regained = (await fixture.inbox("carol")).entries;
    expect([
        regained
            .map((entry) => [entry.notice.name, entry.isUnread] as const)
            .toSorted(([left], [right]) => left.localeCompare(right)),
        regained.some((entry) => entry.notification.id === mentioned.notification.id),
        fixture.pushes.requests.length,
        fixture.mails.sent.map((mail) => mail.to),
    ]).toEqual([
        [
            ["mention", true],
            ["share", true],
            ["share", true],
        ],
        true,
        1,
        [],
    ]);
});

test("hide a mention from a person without access", async () => {
    await using fixture = await TestNotification.open();
    await fixture.contact("carol", { timeZone: "Europe/Zurich" });
    await fixture.browser("carol", "/carol");

    // mention carol on a document alice shares with nobody
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        remark(fixture.scope, plan.id, ", a question", [fixture.subject("carol")]),
    );
    await fixture.simulation.idle();

    // show and alert nothing, the notice telling her of a document she cannot read
    const hidden = (await fixture.inbox("carol")).entries;
    expect([hidden, fixture.pushes.requests.length, fixture.mails.sent.length]).toEqual([[], 0, 0]);
});

test("notify the person a document is shared with", async () => {
    await using fixture = await TestNotification.open();
    await fixture.contact("carol", { timeZone: "Europe/Zurich" });
    await fixture.browser("carol", "/carol");

    // share a document with carol
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const viewer = await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: fixture.subject("carol"),
        }),
    );
    await fixture.simulation.idle();

    // make carol an editor
    await fixture.wait(20);
    await fixture.call(
        "alice",
        relationship.call("update", {
            scope: fixture.scope.spaceId,
            id: viewer.id,
            role: Role.EDITOR,
        }),
    );
    await fixture.simulation.idle();

    // expect one notice
    const told = (await fixture.inbox("carol")).entries.map((entry) => [
        NotificationContent.of(entry.notice).line(),
        entry.notice.reason,
    ]);
    expect(told).toEqual([["Launch plan: alice shared this with you", "share"]]);
});

test("notify a share by a role of the space", async () => {
    // create a role
    await using fixture = await TestNotification.open();
    await fixture.space.role("Reader", [document.permission("read")], []);
    const { database } = fixture.space;
    const reader = present(
        await database
            .snapshot()
            .read(role.table)
            .findFirst({ where: { name: "Reader" } }),
        "the role 'Reader'",
    );

    // share a document with bob by it
    const { spaceId } = fixture.scope;
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(spaceId, plan.id),
            role: role.reference(spaceId, reader.id),
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // expect one notice without a text
    const told = (await fixture.inbox("bob")).entries.map(({ notice: each }) => [
        NotificationContent.of(each).line(),
        each.body,
    ]);
    expect(told).toEqual([["Launch plan: alice shared this with you", ""]]);
});

test("notify a share with an email contact", async () => {
    await using fixture = await TestNotification.open();

    // share a document with bob and dana's email
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    for (const subject of [
        fixture.subject("bob"),
        Contact.subject(Contact.email("dana@example.test")),
    ]) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(fixture.scope.spaceId, plan.id),
                role: Role.VIEWER,
                subject,
            }),
        );
    }
    await fixture.simulation.idle();

    // read alice's and bob's notices
    const told = async (person: Person) =>
        (await fixture.inbox(person)).entries.map((entry) =>
            NotificationContent.of(entry.notice).line(),
        );
    expect({ alice: await told("alice"), bob: await told("bob") }).toEqual({
        alice: [],
        bob: ["Launch plan: alice shared this with you"],
    });
});

test("notify the person who claims a share", async () => {
    // share a document with bob's address
    await using fixture = await TestNotification.open();
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const share = await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: Contact.subject(Contact.email("bob@example.test")),
        }),
    );
    await fixture.simulation.idle();
    const before = (await fixture.inbox("bob")).entries;

    // claim the share for bob an hour later, as the space does at the first visit
    await fixture.wait(60);
    const claimedAt = fixture.clock.now();
    const store = await fixture.space.store();
    await store.mutate(store.as(relationship), {
        calls: [
            relationship.call("claim", {
                scope: fixture.scope.spaceId,
                id: share.id,
                subject: fixture.subject("bob"),
            }),
        ],
        id: RequestId.create(fixture.environment),
    });
    await fixture.simulation.idle();

    // expect one notice for bob at the time of the claim, and none for alice
    const told = async (person: Person) =>
        (await fixture.inbox(person)).entries.map(({ notice: each, isUnread }) => ({
            line: NotificationContent.of(each).line(),
            actor: each.actor,
            isRecent: each.occurredAt >= claimedAt,
            isUnread,
        }));
    expect({ before, alice: await told("alice"), bob: await told("bob") }).toEqual({
        before: [],
        alice: [],
        bob: [
            {
                line: "Launch plan: alice shared this with you",
                actor: fixture.subject("alice"),
                isRecent: true,
                isUnread: true,
            },
        ],
    });
});

/** How long a relayed page may take on the world's clock before the read gives up. */
const RELAY_TIMEOUT = 5000;

test("record and replicate mentions", async () => {
    // mention each other in a shared document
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
    const say = (person: Person, text: string, people: readonly Person[]) =>
        fixture.call(
            person,
            remark(
                fixture.scope,
                plan.id,
                text,
                people.map((name) => fixture.subject(name)),
            ),
        );
    await say("bob", " a question", ["alice", "bob"]);
    await say("alice", " a second question", ["alice", "bob", "dave"]);
    await fixture.simulation.idle();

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
        const pages = (await fixture.space.store()).source.relay(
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
            { ...row.change, text: TITLE_LINE.plain(row.change.text) },
            row.count,
        ]),
        replicated: [await first(fixture.subject("alice")), await first(fixture.subject("bob"))],
    }).toEqual({
        // notify each mentioned reader but the author
        notices: [
            [
                fixture.subject("alice"),
                fixture.subject("bob"),
                "mention",
                "mention",
                { title: "Launch plan", text: "@alice @bob @dave a second question" },
                1,
            ],
            [
                fixture.subject("bob"),
                fixture.subject("alice"),
                "share",
                "share",
                { title: "Launch plan", text: "" },
                1,
            ],
            [
                fixture.subject("bob"),
                fixture.subject("alice"),
                "mention",
                "mention",
                { title: "Launch plan", text: "@alice @bob @dave a second question" },
                1,
            ],
        ],
        // replicate alice's notices to alice alone
        replicated: [[["insert", fixture.subject("alice").id]], []],
    });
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
                    page.publication === DURABLE_PUBLICATION && page.subject?.id === recipientId,
            )
            .flatMap((page) =>
                Object.values(DurableParameters.parse(page.parameters).queries ?? {})
                    .filter((query) => query.object === "space" || query.object === "notice")
                    .map((query) => [page.scope, query]),
            );

        return sorted(listed);
    };
    const guest = await follows();

    // let the account's owner make alice an owner of the account too, its home served beside the space
    await fixture.serve(Account.home(fixture.space.account));
    await fixture.space.owner.client(objectPackage).relationship.create({
        object: account.reference(fixture.space.owner.id, fixture.space.account),
        relation: "owner",
        subject: fixture.subject("alice"),
    });
    const owner = await follows();

    // follow the space, its title and her personal account's spaces as its guest, then the account's spaces and their notices as their owner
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
        guest: sorted([
            accountSpaces(personal),
            oneSpace(fixture.scope.spaceId),
            notices(fixture.scope.spaceId),
        ]),
        owner: sorted([
            accountSpaces(personal),
            oneSpace(fixture.scope.spaceId),
            accountSpaces(fixture.space.account),
            notices(Account.home(fixture.space.account)),
            notices(fixture.scope.spaceId),
        ]),
    });
});

test("follow a space until its guest leaves", async () => {
    await using fixture = await TestNotification.open();
    const { space: home } = await fixture.home("erin");
    const read = async () => {
        await fixture.simulation.idle();
        const rows = await home.database
            .select()
            .from(space.table)
            .where(eq(space.table.id, fixture.scope.spaceId));

        // keep the fields erin may read
        return rows.map((row) =>
            Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)),
        );
    };
    const guest = await read();

    // end erin's relation to the space
    const [related] = await home.database
        .select({ id: relationship.table.id })
        .from(relationship.table)
        .where(eq(relationship.table.objectId, fixture.scope.spaceId));
    await fixture.space.owner.client(objectPackage).relationship.delete({
        scope: fixture.space.account,
        id: present(related, "erin's relation").id,
    });
    const stranger = await read();

    // expect the title and looks of the space, then nothing
    expect({ guest, stranger }).toEqual({
        guest: [
            {
                id: fixture.scope.spaceId,
                scope: fixture.space.account,
                name: "space",
                title: "space",
                color: "red",
                revision: 5,
            },
        ],
        stranger: [],
    });
});

/** Follow the spaces of an account at the universe. */
function accountSpaces(accountId: string): unknown[] {
    return universeSpaces({ scope: accountId });
}

/** Follow one space at the universe. */
function oneSpace(spaceId: string): unknown[] {
    return universeSpaces({ id: spaceId });
}

/** Follow some spaces at the universe. */
function universeSpaces(where: { readonly scope: string } | { readonly id: string }): unknown[] {
    return [
        Scope.universe.id,
        { object: "space", package: space.package.id, scope: EVERY_SCOPE, where },
    ];
}

/** Sort follows by their JSON. */
function sorted(follows: readonly unknown[]): unknown[] {
    return follows.toSorted((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
}

test("deliver mentions", async () => {
    await using fixture = await TestNotification.open();

    // share two documents with bob
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    const draft = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Draft", body: [] }),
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
            object: document.reference(fixture.scope.spaceId, draft.id),
            role: Role.VIEWER,
            subject: fixture.subject("bob"),
        }),
    );
    await fixture.simulation.idle();

    // give bob a laptop, a phone and an email
    for (const shared of [plan, draft]) {
        await fixture.call(
            "bob",
            receipt.call("create", {
                scope: fixture.homeScope("bob").spaceId,
                object: document.reference(fixture.scope.spaceId, shared.id),
            }),
        );
    }
    await fixture.wait(1);
    const phone = await fixture.browser("bob", "/bob");
    const laptop = fixture.client("bob");

    // mention bob while he is away, badging his inbox and alerting his laptop and phone, the email waiting in its run
    await fixture.call(
        "alice",
        remark(fixture.scope, plan.id, ", tighten the intro", [fixture.subject("bob")]),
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
            id: first.notification.id,
            scope: home,
            notice: { scope: fixture.scope.spaceId, id: first.notice.id },
            object: first.notice.host,
            title: "alice mentioned you",
            subtitle: "Launch plan",
            body: "@bob, tighten the intro",
            interruption: "active",
            actions: [],
        },
        [["normal", 86_400, 32]],
    ]);

    // mention bob again, alerting his laptop and his phone and holding the email 15 minutes
    await fixture.call(
        "alice",
        remark(fixture.scope, draft.id, ", see the draft", [fixture.subject("bob")]),
    );
    await fixture.simulation.idle();
    const second = present(
        (await fixture.inbox("bob")).entries.find(
            (entry) =>
                entry.notice.name === "mention" && entry.notification.id !== first.notification.id,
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
        receipt.call("create", {
            scope: fixture.homeScope("bob").spaceId,
            object: first.notice.parent,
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
        [
            [
                "bob@example.test",
                "Draft · alice mentioned you",
                TestNotification.letter([
                    "alice mentioned you in space",
                    "Draft",
                    "@bob, see the draft",
                    `Open:\n${TestNotification.link(document.reference(fixture.scope.spaceId, draft.id))}`,
                ]),
                "string",
            ],
        ],
        ["desktop", "push"],
        ["desktop", "email", "push"],
    ]);

    // read the second too, clearing the badge
    await fixture.call(
        "bob",
        receipt.call("create", {
            scope: fixture.homeScope("bob").spaceId,
            object: second.notice.parent,
        }),
    );
    expect((await fixture.inbox("bob")).unread()).toBe(0);
});

test("notify a mentioned group's members", async () => {
    await using fixture = await TestNotification.open();
    await fixture.join("bob");
    await fixture.join("carol");

    // make bob and carol the members of the account's design group
    const owner = fixture.space.owner;
    const design = await owner.client(accountPackage).group.create({
        scope: fixture.space.account,
        name: "Design",
    });
    const team = group.reference(fixture.space.account, design.id);
    for (const person of ["bob", "carol"] as const) {
        await owner.client(objectPackage).relationship.create({
            object: team,
            relation: "member",
            subject: fixture.subject(person),
        });
    }

    // share a document with the group, then mention the group on it
    const members = { ...team, relation: "member" };
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...fixture.scope, title: "Launch plan", body: [] }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: document.reference(fixture.scope.spaceId, plan.id),
            role: Role.VIEWER,
            subject: members,
        }),
    );
    await fixture.call("alice", remark(fixture.scope, plan.id, ", a question", [members]));

    // wait for the retried notices
    const unread = async (person: Person) => (await fixture.inbox(person)).unread();
    const counts = async () => [await unread("bob"), await unread("carol"), await unread("dave")];
    await fixture.simulation.until(async () => (await counts())[0] === 2, RETRY_WAIT);

    // notify each member once, beside the space shared with them
    expect(await counts()).toEqual([2, 2, 0]);
});

test("mention only readers of a guarded text, without its passage", async () => {
    // share a document with bob, who reads it, and carol, who writes it
    await using fixture = await TestNotification.open();
    const { scope } = fixture;
    const plan = await fixture.call(
        "alice",
        document.call("create", { ...scope, title: "Launch plan", body: [] }),
    );
    for (const [person, given] of [
        ["bob", Role.VIEWER],
        ["carol", Role.EDITOR],
    ] as const) {
        await fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(scope.spaceId, plan.id),
                role: given,
                subject: fixture.subject(person),
            }),
        );
    }

    // mention both in the remarks
    const mentioned = [fixture.subject("bob"), fixture.subject("carol")];
    await fixture.call("alice", remark(scope, plan.id, ", cut zinc", mentioned, "remarks"));
    await fixture.simulation.idle();
    const told = (await fixture.notices())
        .filter((row) => row.name === "mention")
        .map((row) => [row.recipient, row.body]);

    // expect carol alone told, with what happened in place of the passage
    expect(told).toEqual([[fixture.subject("carol"), "Edited document"]]);
});
