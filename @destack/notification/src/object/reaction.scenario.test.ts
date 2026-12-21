import { Role } from "@destack/access";
import { article, TestActivity } from "../test/index.ts";
import { expect, refusal, test } from "@destack/test";
import { comment, reaction, relationship } from "@destack/object";

test("react once per emoji", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;

    // share an article with a commenter, an app commenting on it and a viewer, and start a thread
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
            subject: actors.app,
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
    const first = await fixture.call(
        "alice",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [{ text: "Ship it?" }],
        }),
    );

    // let the commenter react to the article once per emoji, and the app too
    const thumbs = await fixture.call(
        "bob",
        reaction.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            emoji: "👍",
        }),
    );
    expect(
        await refusal(
            fixture.call(
                "bob",
                reaction.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    emoji: "👍",
                }),
            ),
        ),
    ).toEqual([
        "CONFLICT",
        "OBJECT_EXISTS",
        "'reaction' with the same 'parent, author, and emoji' already exists",
    ]);
    await fixture.call(
        "bob",
        reaction.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            emoji: "👨🏻‍❤️‍💋‍👨🏼",
        }),
    );
    await fixture.call(
        "app",
        reaction.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            emoji: "👍",
        }),
    );
    await fixture.call(
        "app",
        reaction.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(comment, first.id),
            emoji: "🎉",
        }),
    );

    // refuse the viewer a reaction to the article and to its comment, since reactions follow commenting
    expect(
        await refusal(
            fixture.call(
                "carol",
                reaction.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    emoji: "🎉",
                }),
            ),
        ),
    ).toEqual(fixture.forbidden("carol", "article.react", draft.id));
    expect(
        await refusal(
            fixture.call(
                "carol",
                reaction.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(comment, first.id),
                    emoji: "🎉",
                }),
            ),
        ),
    ).toEqual(fixture.forbidden("carol", "comment.react", first.id));

    // count the reactions on the article and on the comment
    expect([
        (await fixture.call("carol", article.call("get", { ...scope, id: draft.id })))
            .reactionCount,
        (await fixture.call("carol", comment.call("get", { scope: scope.spaceId, id: first.id })))
            .reactionCount,
    ]).toEqual([3, 1]);

    // take back a reaction only as its author
    expect(
        await refusal(
            fixture.call("app", reaction.call("delete", { scope: scope.spaceId, id: thumbs.id })),
        ),
    ).toEqual(fixture.forbidden("app", "reaction.delete", thumbs.id));
    await fixture.call("bob", reaction.call("delete", { scope: scope.spaceId, id: thumbs.id }));
    const reactions = (await fixture.list("bob", reaction)).map((row) => [
        row.parent.type,
        row.emoji,
        row.author.id,
    ]);
    expect(reactions).toEqual([
        ["article", "👨🏻‍❤️‍💋‍👨🏼", actors.bob.id],
        ["article", "👍", actors.app.id],
        ["comment", "🎉", actors.app.id],
    ]);
    expect(
        (await fixture.call("bob", article.call("get", { ...scope, id: draft.id }))).reactionCount,
    ).toBe(2);
});
