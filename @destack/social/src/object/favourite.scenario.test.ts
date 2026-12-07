import { type Actor, article, TestSocial } from "../test/index.ts";
import { expect, test } from "@destack/test";
import { favourite } from "./index.ts";

test("star an object once per principal", async () => {
    await using fixture = await TestSocial.open();
    const { scope, actors } = fixture;
    const draft = await fixture.call(
        "alice",
        article.call("create", { ...scope, title: "Launch plan" }),
    );
    await fixture.call(
        "alice",
        article.call("grant", {
            ...scope,
            id: draft.id,
            relation: "viewer",
            subject: actors.bob,
        }),
    );

    // let the owner and the viewer each star the draft, the viewer twice
    const pointed = { ...TestSocial.host(article, draft.id).parent, scope: scope.spaceId };
    const star = (actor: Actor) =>
        fixture.call(actor, favourite.call("create", { ...scope, object: pointed }));
    await star("alice");
    const starred = await star("bob");
    const restarred = await star("bob");
    expect(restarred.id).toBe(starred.id);

    // show each principal only its own
    const owned = async (actor: Actor) =>
        (await fixture.list(actor, favourite)).map((row) => row.owner.id);
    expect([await owned("bob"), await owned("alice")]).toEqual([
        [actors.bob.id],
        [actors.alice.id],
    ]);
});
