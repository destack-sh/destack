import { expect, test } from "@destack/test";
import { update } from "@destack/object";
import { notice, subscription } from "./index.ts";
import { type Actor, article, TestActivity } from "../test/index.ts";

test("notify an article's subscribers of a posted update", async () => {
    await using fixture = await TestActivity.open();
    const { scope, actors } = fixture;
    const notices = async (actor: Actor) =>
        (await fixture.list(actor, notice)).map((row) => [row.name, row.reason, row.change]);

    // share an article with an editor and a viewer, the viewer subscribing to it
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    for (const [subject, relation] of [
        [actors.bob, "editor"],
        [actors.carol, "viewer"],
    ] as const) {
        await fixture.call(
            "alice",
            article.call("grant", { ...scope, id: draft.id, relation, subject }),
        );
    }
    await fixture.call(
        "carol",
        subscription.call("create", { ...scope, ...TestActivity.host(article, draft.id) }),
    );

    // post an update as the editor, notifying everyone else subscribed to the article
    await fixture.call(
        "bob",
        update.call("create", {
            scope: scope.spaceId,
            ...TestActivity.host(article, draft.id),
            health: "atRisk",
            body: [{ text: "Copy review slipped a day" }],
        }),
    );
    await fixture.simulation.idle();
    expect([
        await notices("alice"),
        await notices("bob"),
        await notices("carol"),
        await notices("dave"),
    ]).toEqual([
        [
            [
                "posted",
                "author",
                { title: "Update on Launch plan", text: "Copy review slipped a day" },
            ],
        ],
        [],
        [
            [
                "posted",
                "subscribed",
                { title: "Update on Launch plan", text: "Copy review slipped a day" },
            ],
        ],
        [],
    ]);
});
