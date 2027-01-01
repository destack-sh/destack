import { PermissionReference, principal } from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import { argument, plural, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { field } from "../field/field.ts";
import { defineObject } from "../object/index.ts";
import { shareable } from "../trait/index.ts";
import { comment } from "./comment.ts";

test("reserve writing comments, leaving managing shared objects to roles", () => {
    // define shared pages, managed by their owners and the space's managers
    const page = defineObject({
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        traits: [shareable({})],
    });

    // read whether roles may grant each permission by name
    const authorizer = new Authorizer([page.policy, comment.policy], []);
    const reserved = [
        { type: page, name: "manage" },
        { type: comment, name: "write" },
    ].map(({ type, name }) =>
        authorizer.schema.reserved.has(
            PermissionReference.key({ packageId: type.package.id, type: type.name, name }),
        ),
    );

    // reserve the author's comment, as a page's manage holds the scope's managers by declaration
    expect(reserved).toEqual([false, true]);
});

test("undo resolving and reopening a thread", () => {
    // invert both on one thread
    const input = { id: "comment-01996ab0-0000-7000-8000-000000000001" };
    const inverses = (["resolve", "reopen"] as const).map((name) =>
        comment.method(name).inverse?.({ object: comment, name, input }, 0),
    );

    // expect each to call the other
    expect(inverses).toEqual([[comment.call("reopen", input)], [comment.call("resolve", input)]]);
});

test("undo moving a thread's card", () => {
    // pull the card out of a bubble, then move the card
    const input = { id: "comment-01996ab0-0000-7000-8000-000000000001", place: { x: 90, y: 40 } };
    const inverses = [null, { x: 10, y: 20 }].map((place) =>
        comment
            .method("move")
            .inverse?.({ object: comment, name: "move", input, before: { ...input, place } }, 0),
    );

    // expect the place before, none for the bubble
    expect(inverses).toEqual([
        [comment.call("move", { ...input, place: null })],
        [comment.call("move", { ...input, place: { x: 10, y: 20 } })],
    ]);
});
