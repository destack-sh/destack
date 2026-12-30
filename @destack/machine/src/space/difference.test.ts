import { principal } from "@destack/access";
import { subscription } from "@destack/notification/object";
import objectPackage from "@destack/object/package";
import { Identifier, type JsonObject } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { journal } from "../../tests/fixture/journal.ts";
import { AccessField, principalsOf } from "./difference.ts";

test("list the principals a row names", () => {
    // name each kind of principal in a reference with its type beside it
    const environment = testSimulation().environment("test");
    const create = (kind: Parameters<typeof Identifier.create>[0]) =>
        Identifier.create(kind, environment);
    const user = create("user");
    const agent = create("agent");
    const group = create("group");
    const note = create("note");
    const row: JsonObject = {
        id: note,
        title: user,
        body: `for ${agent}`,
        createdById: user,
        createdByType: principal.user.name,
        ownerId: "email:dora@example.org",
        ownerType: principal.contact.name,
        ownerScope: Scope.universe.id,
        reviewerId: agent,
        reviewerType: principal.agent.name,
        teamId: group,
        assigneeId: user,
        parentId: note,
        parentType: "note",
        archivedAt: null,
    };

    // read them without the texts, the author and the other objects
    expect(principalsOf(row)).toEqual(["email:dora@example.org", agent, group, user]);
});

test("read the same principals with and without the type", () => {
    // compare the fields that give access with what a row of an unknown type names
    const id = Identifier.create("user", testSimulation().environment("test"));
    for (const type of Object.values(journal.objects)) {
        const fields = AccessField.of(type);
        const row = Object.fromEntries<string>(
            fields.flatMap(({ id: column }) => [
                [column, id],
                [column.replace(/Id$/u, "Type"), principal.user.name],
            ]),
        );
        expect(principalsOf(row)).toEqual(fields.flatMap((each) => each.principal(row) ?? []));
    }
});

test("decide on another person in a field", () => {
    // read the decision for each field with access
    const { favorite, reaction, comment, grantRequest } = objectPackage.objects;
    const { diary } = journal.objects;
    const types = [favorite, subscription, reaction, comment, grantRequest, diary];
    const decisions = types.map((type) => [
        type.name,
        Object.fromEntries(AccessField.of(type).map(({ id, replacement }) => [id, replacement])),
    ]);
    expect(Object.fromEntries(decisions)).toEqual({
        favorite: { ownerId: "delete" },
        subscription: { ownerId: "delete", parentId: "delete" },
        reaction: { authorId: "delete", parentId: "delete" },
        comment: { authorId: "none", parentId: "none" },
        "grant-request": { delegateId: "replace", delegateSpaceId: "clear", parentId: "clear" },
        diary: { ownerId: "replace" },
    });
});
