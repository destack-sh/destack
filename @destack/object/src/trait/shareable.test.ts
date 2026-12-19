import { expect, test } from "@destack/test";
import { none, permission, principal, relation, through, union } from "@destack/access";
import { defineObject, field, nested, shareable } from "../index.ts";
import { space } from "../test/space.ts";
import { argument, plural, t } from "@destack/locale";

/** A board shared through the roles, containing cards. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ update: method.update() }),
);

/** Grant a permission through each of some relations. */
function holders(...relations: string[]): ReturnType<typeof relation>[] {
    return relations.map((name) => relation(name));
}

test("derive inherited role permissions", () => {
    // declare folders as scopes shared through the roles, containing boards, which contain cards with a separate verb
    const folder = defineObject({
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: {},
        container: "scope",
        access: {
            relations: { auditor: { subjects: [principal.user] } },
            permissions: { read: relation("auditor") },
        },
        traits: [shareable({})],
    });
    const sheet = defineObject({
        name: "sheet",
        plural: "sheets",
        title: t`${plural(argument("count"), { one: "sheet", other: "sheets" })}`,
        scope: folder,
        fields: {},
        traits: [shareable({})],
    });
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: { starred: field.boolean().default(false) },
            access: {
                permissions: { star: none() },
            },
            traits: [nested({ in: board, add: "write" }), shareable({})],
        },
        (method) => ({
            star: method.update({ permission: "star", fields: ["starred"] }),
        }),
    );

    // derive each permission from its holders and the same inherited permission
    const derived = (inherit: (name: string) => ReturnType<typeof through>[]) => ({
        member: union(...holders("owner", "editor", "commenter", "viewer"), ...inherit("member")),
        read: union(...holders("commenter", "viewer"), ...inherit("read"), permission("write")),
        comment: union(...holders("owner", "editor", "commenter"), ...inherit("comment")),
        write: union(...holders("editor"), ...inherit("write"), permission("manage")),
        manage: union(...holders("owner"), ...inherit("manage")),
        list: permission("read"),
        create: permission("write"),
        delete: permission("write"),
    });
    expect([
        card.policy.definition.permissions,
        sheet.policy.definition.permissions,
        sheet.policy.definition.relations["folder"],
        folder.policy.definition.permissions,
        Object.keys(folder.policy.definition.relations).toSorted(),
        Object.keys(card.fields),
    ]).toEqual([
        { ...derived((name) => [through("parent", name)]), star: none() },
        derived((name) => [through("folder", name)]),
        {
            subjects: [{ packageId: folder.policy.package.id, type: "folder" }],
            isScope: true,
        },
        {
            ...derived(() => []),
            manage: union(...holders("owner"), through("scope", "manage")),
            read: union(
                ...holders("commenter", "viewer"),
                relation("auditor"),
                permission("write"),
            ),
        },
        ["auditor", "commenter", "editor", "owner", "scope", "viewer"],
        ["createdBy", "updatedBy", "parent", "owner", "starred"],
    ]);
});
