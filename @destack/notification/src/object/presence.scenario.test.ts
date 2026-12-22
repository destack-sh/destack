import { Role } from "@destack/access";
import type { TextSelection } from "@destack/object";
import { article, type TestFollower, TestActivity } from "../test/index.ts";
import { expect, refusal, test } from "@destack/test";
import { presence, relationship } from "@destack/object";

test("show presence", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        relationship.call("create", {
            object: article.reference(scope.spaceId, draft.id),
            role: Role.VIEWER,
            subject: actors.bob,
        }),
    );

    // let the owner edit the article while the viewer follows who is on it
    const alice = await fixture.follow("alice");
    expect(await rows(alice)).toEqual([]);
    const bob = await fixture.follow("bob");
    expect(await rows(bob)).toEqual([]);
    const editing = await fixture.call(
        "alice",
        presence.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            status: "editing",
            place: { caret: cursor(3) },
        }),
    );
    expect([await rows(alice), await rows(bob)]).toEqual([
        [[actors.alice, "editing", { caret: cursor(3) }]],
        [[actors.alice, "editing", { caret: cursor(3) }]],
    ]);

    // show the owner typing as the cursor moves
    await fixture.call(
        "alice",
        presence.call("update", {
            scope: scope.spaceId,
            id: editing.id,
            place: { caret: cursor(9) },
            status: "typing",
        }),
    );
    expect([await rows(alice), await rows(bob)]).toEqual([
        [[actors.alice, "typing", { caret: cursor(9) }]],
        [[actors.alice, "typing", { caret: cursor(9) }]],
    ]);

    // refuse presence to a stranger, and show the stranger nobody
    expect(
        await refusal(
            fixture.call(
                "carol",
                presence.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    status: "viewing",
                }),
            ),
        ),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `article '${draft.id}' not found`]);
    const carol = await fixture.follow("carol");
    expect(await rows(carol)).toEqual([]);

    // let the viewer join, and only its own client move its presence
    const viewing = await fixture.call(
        "bob",
        presence.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            status: "viewing",
        }),
    );
    const joined = [
        [actors.alice, "typing", { caret: cursor(9) }],
        [actors.bob, "viewing", {}],
    ];
    expect([await rows(alice), await rows(bob)]).toEqual([joined, joined]);
    expect(
        await refusal(
            fixture.call(
                "alice",
                presence.call("update", { scope: scope.spaceId, id: viewing.id, status: "idle" }),
            ),
        ),
    ).toEqual(fixture.forbidden("alice", "presence.write", viewing.id));

    // show the viewer alone once the owner leaves
    await fixture.call("alice", presence.call("delete", { scope: scope.spaceId, id: editing.id }));
    expect(await rows(bob)).toEqual([[actors.bob, "viewing", {}]]);

    // refuse a principal's second presence from one writer
    expect(
        await refusal(
            fixture.call(
                "bob",
                presence.call("create", {
                    scope: scope.spaceId,
                    ...TestActivity.host(article, draft.id),
                    status: "idle",
                }),
            ),
        ),
    ).toEqual([
        "CONFLICT",
        "OBJECT_EXISTS",
        "'presence' with the same 'parent, principal, writerId, and party' already exists",
    ]);

    // move the writer's own presence by setting it again
    await fixture.call(
        "bob",
        presence.call("set", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            status: "editing",
            place: { caret: cursor(4) },
        }),
    );
    expect(await rows(bob)).toEqual([[actors.bob, "editing", { caret: cursor(4) }]]);

    // let another principal reuse the writer only for its own row
    const reused = await fixture.call(
        "bob",
        presence.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            status: "idle",
        }),
        "writer-alice",
    );
    expect(await rows(bob)).toEqual([
        [actors.bob, "editing", { caret: cursor(4) }],
        [actors.bob, "idle", {}],
    ]);
    expect(
        await refusal(
            fixture.call(
                "alice",
                presence.call("update", { scope: scope.spaceId, id: reused.id, status: "editing" }),
            ),
        ),
    ).toEqual(fixture.forbidden("alice", "presence.write", reused.id));
});

/** Read a follower's next rows as principal, status and place, in a stable order. */
async function rows(client: TestFollower) {
    const read = await client.rows();

    return read.map((row) => [row["principal"], row["status"], row["place"]]);
}

/** Select a collapsed point of the body after an offset in alice's first run. */
function cursor(offset: number): TextSelection {
    const at = { element: { run: "alice.1", offset }, side: "after" } as const;

    return { field: "body", anchor: at, head: at, kind: "text" };
}
