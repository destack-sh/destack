import { Role } from "@destack/access";
import { type TextSelection, TextSequence, TextSpan, relationship } from "@destack/object";
import { schema } from "@destack/schema";
import { article, TestActivity } from "../test/index.ts";
import { expect, refusal, test } from "@destack/test";
import { Comment, comment } from "@destack/object";

test("comment in threads", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;

    // share an article with an editor, a commenter and a viewer
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.EDITOR,
            subject: actors.dave,
        }),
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

    // start a thread on a selection of the article's text, and let the commenter reply to it
    await fixture.call(
        "alice",
        article.call("edit", {
            ...scope,
            id: draft.id,
            field: "body",
            edits: [{ insert: "Our launch starts Monday.", run: "alice.1", start: 0 }],
        }),
    );
    const selection: TextSelection = {
        field: "body",
        anchor: { element: { run: "alice.1", offset: 0 }, side: "before" },
        head: { element: { run: "alice.1", offset: 9 }, side: "after" },
        kind: "text",
    };
    const first = await fixture.call(
        "alice",
        comment.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            body: [{ text: "Tighten the intro" }],
            selection,
        }),
    );
    const reply = await fixture.call(
        "bob",
        comment.call("reply", { scope: scope.spaceId, id: first.id, body: [{ text: "Done" }] }),
    );

    // show the viewer the thread, and refuse the viewer a comment
    expect(
        (await fixture.list("carol", comment)).map((row) => [
            TextSpan.plain(schema.array(TextSpan).parse(row["body"])),
            row.author.id,
            row.thread?.id ?? null,
            row.selection,
        ]),
    ).toEqual([
        ["Tighten the intro", actors.alice.id, null, selection],
        ["Done", actors.bob.id, first.id, null],
    ]);
    expect(
        await refusal(
            fixture.call(
                "carol",
                comment.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    body: [{ text: "Nope" }],
                }),
            ),
        ),
    ).toEqual(fixture.forbidden("carol", "article.comment", draft.id));

    // answer a reply to a reply in the thread
    const answer = await fixture.call(
        "bob",
        comment.call("reply", { scope: scope.spaceId, id: reply.id, body: [{ text: "Agreed" }] }),
    );
    expect(answer.thread?.id).toBe(reply.thread?.id);

    // refuse a selection of elements the text never had
    expect(
        await refusal(
            fixture.call(
                "bob",
                comment.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    body: [{ text: "Nope" }],
                    selection: {
                        ...selection,
                        head: { side: "after", element: { run: "bob.9", offset: 0 } },
                    },
                }),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "SELECTION_INVALID",
        "selection in 'body' is invalid: unknown to the host text",
    ]);

    // refuse a selection of a field with no text
    expect(
        await refusal(
            fixture.call(
                "bob",
                comment.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    body: [{ text: "Nope" }],
                    selection: { ...selection, field: "title" },
                }),
            ),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "TEXT_FIELD_INVALID",
        "text field 'title' is invalid: unknown to article",
    ]);

    // let only the author edit a comment's text
    const edit = (text: string, run: string) => ({
        scope: scope.spaceId,
        id: reply.id,
        field: "body" as const,
        edits: new TextSequence().change({ from: 0, to: 0, insert: text }, { run, offset: 0 }),
    });
    await fixture.call("bob", comment.call("edit", edit("Mostly ", "bob.edit")));
    const edited = (await fixture.list("bob", comment)).find((row) => row.id === reply.id);
    expect(TextSpan.plain(schema.array(TextSpan).parse(edited?.["body"]))).toBe("Mostly Done");
    expect(
        await refusal(fixture.call("alice", comment.call("edit", edit("Mine ", "alice.edit")))),
    ).toEqual(fixture.forbidden("alice", "comment.write", reply.id));

    // refuse a commenter resolving another's thread
    expect(
        await refusal(
            fixture.call("bob", comment.call("resolve", { scope: scope.spaceId, id: first.id })),
        ),
    ).toEqual(fixture.forbidden("bob", "comment.resolve", first.id));

    // let an editor resolve the thread through its first comment once, and its author reopen it
    const resolvedAt = fixture.clock.now();
    const resolved = await fixture.call(
        "dave",
        comment.call("resolve", { scope: scope.spaceId, id: first.id }),
    );
    expect(new Comment(resolved).resolution).toEqual({ at: resolvedAt, by: actors.dave });
    expect(
        await refusal(
            fixture.call("dave", comment.call("resolve", { scope: scope.spaceId, id: first.id })),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "THREAD_BLOCKED",
        "cannot resolve the thread: already resolved",
    ]);
    expect(
        await refusal(
            fixture.call("dave", comment.call("resolve", { scope: scope.spaceId, id: reply.id })),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "FIRST_COMMENT_REQUIRED",
        "thread's first comment is required: only it takes replies and resolves the thread",
    ]);
    const reopened = await fixture.call(
        "alice",
        comment.call("reopen", { scope: scope.spaceId, id: first.id }),
    );
    expect(new Comment(reopened).resolution).toBeUndefined();
    expect(
        await refusal(
            fixture.call("alice", comment.call("reopen", { scope: scope.spaceId, id: first.id })),
        ),
    ).toEqual(["PRECONDITION_FAILED", "THREAD_BLOCKED", "cannot reopen the thread: already open"]);

    // let the owner delete another's comment, and refuse a commenter another's
    expect(
        (await fixture.call("alice", article.call("get", { ...scope, id: draft.id }))).commentCount,
    ).toBe(3);
    await fixture.call("alice", comment.call("delete", { scope: scope.spaceId, id: reply.id }));
    await fixture.call(
        "alice",
        comment.call("reply", { scope: scope.spaceId, id: first.id, body: [{ text: "Reworded" }] }),
    );
    expect(
        await refusal(
            fixture.call("bob", comment.call("delete", { scope: scope.spaceId, id: first.id })),
        ),
    ).toEqual(fixture.forbidden("bob", "comment.delete", first.id));

    // count the article's comments, and delete the thread's replies with its first comment
    expect(
        (await fixture.call("alice", article.call("get", { ...scope, id: draft.id }))).commentCount,
    ).toBe(3);
    await fixture.call("alice", comment.call("delete", { scope: scope.spaceId, id: first.id }));
    expect([
        await fixture.list("alice", comment),
        (await fixture.call("alice", article.call("get", { ...scope, id: draft.id }))).commentCount,
    ]).toEqual([[], 0]);
});
