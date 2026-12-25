import { Role } from "@destack/access";
import { type Actor, article, TestActivity } from "../test/index.ts";
import { expect, test } from "@destack/test";
import { favorite, relationship } from "@destack/object";
import objectPackage from "@destack/object/package";

test("star an object once per principal", async () => {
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

    // let the owner and the viewer each star the draft, the viewer twice
    const pointed = { ...TestActivity.host(article, draft.id).parent, scope: scope.spaceId };
    const star = (actor: Actor) =>
        fixture.call(actor, favorite.call("create", { scope: scope.spaceId, object: pointed }));
    await star("alice");
    const starred = await star("bob");
    const restarred = await star("bob");
    expect(restarred.id).toBe(starred.id);

    // expect only their own favorites
    const owned = async (actor: Actor) =>
        (await fixture.list(actor, favorite)).map((row) => row.owner.id);
    const { space } = fixture;
    const owner = space.person(space.owner).client(objectPackage);
    const others = await owner.favorite.findMany({ scope: scope.spaceId });
    expect([await owned("bob"), await owned("alice"), others]).toEqual([
        [actors.bob.id],
        [actors.alice.id],
        [],
    ]);
});
