import { Role } from "@destack/access";
import { nth, present, schema } from "@destack/schema";
import { notice, subscription } from "./index.ts";
import { expect, test } from "@destack/test";
import { comment, TextSpan, TITLE_LINE, relationship } from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { type Actor, article, TestActivity } from "../test/index.ts";
import type { Subject } from "@destack/sync";

test("notify mentions and replies", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;
    const notices = async (actor: Actor) =>
        (await fixture.list(actor, notice)).map((row) => [row.name, row.parent.type, row.reason]);

    // share an article with two commenters and a viewer subscribing to it
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.COMMENTER,
            subject: actors.bob,
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.COMMENTER,
            subject: actors.carol,
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.VIEWER,
            subject: actors.dave,
        }),
    );
    await fixture.call(
        "dave",
        subscription.call("create", { ...scope, ...TestActivity.host(article, draft.id) }),
    );

    // start a thread mentioning a commenter, announcing it to the article's other subscribers for their reasons
    const first = await fixture.call(
        "bob",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [mentionOf(actors.carol), { text: ", tighten the intro" }],
        }),
    );
    await fixture.simulation.idle();
    expect([
        await notices("alice"),
        await notices("bob"),
        await notices("carol"),
        await notices("dave"),
    ]).toEqual([
        [["thread", "comment", "author"]],
        [["share", "article", "share"]],
        [
            ["share", "article", "share"],
            ["mention", "comment", "mention"],
        ],
        [
            ["share", "article", "share"],
            ["thread", "comment", "subscribed"],
        ],
    ]);

    // list no one's notices to the space's owner
    const owner = fixture.space.person(fixture.space.owner);
    const listed = schema
        .looseObject({ items: schema.array(schema.unknown()) })
        .parse(await owner.call(notice.call("list", { ...scope })));
    expect(listed.items).toEqual([]);

    // carry the article, who mentioned carol and the start of the comment's text
    const mentioned = present(
        (await fixture.list("carol", notice)).find((row) => row.name === "mention"),
        "carol's mention notice",
    );
    expect([mentioned.host, mentioned.packageId, mentioned.change, mentioned.thread]).toEqual([
        article.reference(scope.spaceId, draft.id),
        notice.package.id,
        {
            title: "Launch plan",
            text: `${Mention.link(actors.carol, "@carol@example.test")}, tighten the intro`,
        },
        first.id,
    ]);

    // move the thread's card, which notifies nobody
    await fixture.call(
        "bob",
        comment.call("move", { scope: scope.spaceId, id: first.id, place: { x: 120, y: 40 } }),
    );
    await fixture.simulation.idle();

    // notify the thread of replies, each person for their own reason
    await fixture.call(
        "carol",
        comment.call("reply", { scope: scope.spaceId, id: first.id, body: [{ text: "Agreed" }] }),
    );
    await fixture.simulation.idle();
    await fixture.call(
        "alice",
        comment.call("reply", {
            scope: scope.spaceId,
            id: first.id,
            body: [mentionOf(actors.bob), { text: ", ship it" }],
        }),
    );
    await fixture.simulation.idle();
    expect([
        await notices("alice"),
        await notices("bob"),
        await notices("carol"),
        await notices("dave"),
    ]).toEqual([
        [["thread", "comment", "author"]],
        [
            ["share", "article", "share"],
            ["reply", "comment", "author"],
            ["mention", "comment", "mention"],
        ],
        [
            ["share", "article", "share"],
            ["mention", "comment", "mention"],
            ["reply", "comment", "mention"],
        ],
        [
            ["share", "article", "share"],
            ["thread", "comment", "subscribed"],
        ],
    ]);

    // answer the reply from bob's notice, replying in its thread
    const bobReply = present(
        (await fixture.list("bob", notice)).find((row) => row.name === "reply"),
        "bob's reply notice",
    );
    await fixture.call(
        "bob",
        notice.call("act", {
            ...scope,
            id: bobReply.id,
            action: "comment.reply",
            text: "Shipping",
        }),
    );
    const thread = (await fixture.list("bob", comment)).map((row) => [
        TextSpan.plain(schema.array(TextSpan).parse(row["body"])),
        row.author.id,
        row.thread?.id ?? null,
    ]);
    expect(thread).toEqual([
        ["\uFFFC, tighten the intro", actors.bob.id, null],
        ["Agreed", actors.carol.id, first.id],
        ["\uFFFC, ship it", actors.alice.id, first.id],
        ["Shipping", actors.bob.id, first.id],
    ]);
});

test("notify duplicate mentions once", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;

    // share an article with a commenter, and mention them twice in one comment
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.COMMENTER,
            subject: actors.bob,
        }),
    );
    const first = await fixture.call(
        "alice",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [
                mentionOf(actors.bob),
                { text: ", " },
                mentionOf(actors.bob),
                { text: ": tighten the intro " },
                { node: { type: "icon", value: "rocket" } },
            ],
        }),
    );
    await fixture.simulation.idle();

    // expect a mention and a share notice
    const notices = (await fixture.list("bob", notice)).map((row) => [
        row.name,
        row.parent.type,
        row.reason,
        { ...row.change, text: TITLE_LINE.plain(row.change.text) },
    ]);
    expect(notices).toEqual([
        ["share", "article", "share", { title: "Launch plan", text: "" }],
        [
            "mention",
            "comment",
            "mention",
            {
                title: "Launch plan",
                text: "@bob@example.test, @bob@example.test: tighten the intro :rocket:",
            },
        ],
    ]);

    // reply in the thread, answered with the new reply and not the thread's first comment
    const replied = await fixture.call(
        "bob",
        comment.call("reply", { scope: scope.spaceId, id: first.id, body: [{ text: "Done" }] }),
    );
    const body = schema.array(TextSpan).parse(Reflect.get(replied, "body"));
    expect([replied.thread?.id, TextSpan.plain(body)]).toEqual([first.id, "Done"]);
});

test("subscribe thread participants", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;
    const subscriptions = async (actor: Actor) =>
        (await fixture.list(actor, subscription)).map((row) => [row.parent.type, row.reason]);

    // subscribe the article's creator, and let a commenter subscribe before anyone mentions them
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.COMMENTER,
            subject: actors.bob,
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.VIEWER,
            subject: actors.carol,
        }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.VIEWER,
            subject: actors.app,
        }),
    );
    await fixture.call(
        "bob",
        subscription.call("create", { ...scope, ...TestActivity.host(article, draft.id) }),
    );

    // write a comment mentioning someone who cannot read the article, notifying only its readers
    const first = await fixture.call(
        "alice",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [
                mentionOf(actors.bob),
                { text: ", " },
                mentionOf(actors.carol),
                { text: " and " },
                mentionOf(actors.dave),
                { text: ", see the app's notes" },
            ],
        }),
    );
    await fixture.simulation.idle();

    // subscribe a thread's author to it and the mentioned readers to the article with their reasons
    expect([
        await subscriptions("alice"),
        await subscriptions("bob"),
        await subscriptions("carol"),
        await subscriptions("dave"),
    ]).toEqual([
        [
            ["article", "author"],
            ["comment", "author"],
        ],
        [
            ["article", "subscribed"],
            ["comment", "mention"],
        ],
        [["comment", "mention"]],
        [],
    ]);

    // subscribe the replier and the mentioned
    const answer = await fixture.call(
        "bob",
        comment.call("reply", {
            scope: scope.spaceId,
            id: first.id,
            body: [mentionOf(actors.carol), { text: ", agreed" }],
        }),
    );
    await fixture.simulation.idle();
    expect([await subscriptions("bob"), await subscriptions("carol")]).toEqual([
        [
            ["article", "subscribed"],
            ["comment", "mention"],
            ["comment", "author"],
        ],
        [
            ["comment", "mention"],
            ["comment", "mention"],
        ],
    ]);

    // subscribe the people an edit mentions first, never an app
    const kept = nth(await fixture.list("carol", subscription), 1);
    await fixture.call(
        "carol",
        subscription.call("delete", {
            ...scope,
            id: present(kept.id, "carol's thread subscription"),
        }),
    );
    await fixture.call(
        "bob",
        comment.call("edit", {
            scope: scope.spaceId,
            id: answer.id,
            field: "body",
            edits: [{ insert: { type: "mention", value: actors.app }, run: "bob.edit", start: 0 }],
        }),
    );
    await fixture.simulation.idle();
    expect([await subscriptions("carol"), await subscriptions("app")]).toEqual([
        [["comment", "mention"]],
        [],
    ]);

    // subscribe each mentioned principal
    await fixture.call(
        "bob",
        comment.call("reply", {
            scope: scope.spaceId,
            id: first.id,
            body: [mentionOf(actors.carol), { text: ", one more" }],
        }),
    );
    await fixture.simulation.idle();
    expect(await subscriptions("carol")).toEqual([
        ["comment", "mention"],
        ["comment", "mention"],
    ]);
});

/** Mention a principal in a text, as a rich text's mention node. */
function mentionOf(subject: Subject): TextSpan {
    return { node: { type: "mention", value: subject } };
}
