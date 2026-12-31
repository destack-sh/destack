import { expect, refusal, test } from "@destack/test";
import {
    Contact,
    intersection,
    none,
    permission,
    member,
    principal,
    relation,
    resource,
    Role,
    through,
    union,
} from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { type ObjectReference, Scope } from "@destack/sync";
import {
    defineObject,
    definePackage,
    field,
    nested,
    type ObjectAccess,
    ObjectError,
    shareable,
} from "../index.ts";
import type { ObjectOptions } from "../object/object.ts";
import type { Sharing } from "./shareable.ts";
import { testIdentity, testSimulation, TestObjectStore } from "../test/index.ts";
import { space } from "../test/space.ts";
import objectPackage from "../package.ts";
import { users } from "../../tests/fixture/user.ts";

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

/** Notes of a space, which people share. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** The package of the notes. */
const notePackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), note],
});

/** Derive each permission from the owner and the same inherited permission. */
function derived(
    inherit: (name: string) => ReturnType<typeof through>[],
    owner = intersection(relation("owner"), member()),
) {
    // take inherited access only while the object inherits
    const gated = (name: string) =>
        inherit(name).length === 0
            ? []
            : [intersection(resource({ access: { eq: "open" } }), union(...inherit(name)))];
    const managers = through("scope", "manage");

    return {
        read: union(owner, ...gated("read"), permission("write")),
        comment: union(owner, ...gated("comment")),
        write: union(owner, ...gated("write"), permission("manage")),
        share: union(owner, ...gated("share"), permission("manage")),
        manage: union(owner, ...gated("manage"), managers),
        list: permission("read"),
        create: permission("write"),
        delete: permission("write"),
    };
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
            ...derived(() => [], relation("owner")),
            read: union(relation("owner"), relation("auditor"), permission("write")),
        },
        ["auditor", "owner", "scope"],
        ["createdBy", "updatedBy", "parent", "owner", "access", "starred"],
    ]);
});

test("refuse a field that the sharing adds", () => {
    expect(() =>
        defineObject({
            name: "folder",
            plural: "folders",
            title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
            scope: space,
            fields: { access: field.string() },
            traits: [shareable({})],
        }),
    ).toThrow(new TypeError("object 'folder' cannot declare field 'access': its sharing adds it"));
});

test("refuse a private access on a scope and a tree", () => {
    // declare each with the option
    const definition = {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: {},
    } as const;
    const secret = shareable({ access: "private" });

    expect(() => defineObject({ ...definition, container: "scope", traits: [secret] })).toThrow(
        new TypeError("object 'folder' is a scope and cannot declare its access"),
    );
    expect(() =>
        defineObject({
            ...definition,
            traits: [nested({ in: "self", optional: true, add: "write" }), secret],
        }),
    ).toThrow(new TypeError("object 'folder' is a tree and cannot declare its access"));
});

/** Declare a type by options the types do not check. */
function declare(options: ObjectOptions) {
    return () => defineObject(options);
}

/** Expect a folder refused for an unknown field. */
function invalid(path: string): Error {
    return ObjectError.of(
        "OBJECT_INVALID",
        `object 'folder' of '@destack/object' is invalid: unknown field '${path}'`,
    );
}

test("refuse a field that access, a relation or sharing does not take", () => {
    // read the options as a package built for another version has them, unseen by the types
    const definition = {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: {},
    } as const;
    const former = { limit: { access: { eq: "private" } }, inheritance: "private" };
    const access: ObjectAccess = { ...former, permissions: { read: none() } };
    const sharing: Sharing = { ...former, access: "private" };
    const reader = { ...former, subjects: [principal.user] };

    // refuse each by the package, the object and the field's path
    expect(declare({ ...definition, access })).toThrow(invalid("access.limit"));
    expect(declare({ ...definition, access: { relations: { reader } } })).toThrow(
        invalid("access.relations.reader.limit"),
    );
    expect(declare({ ...definition, traits: [shareable(sharing)] })).toThrow(
        invalid("shareable.limit"),
    );
});

/** Describe a share of an object with a person's address. */
function share(object: ObjectReference, name: string) {
    const subject = Contact.subject(Contact.email(`${name}@example.test`));

    return { object, role: Role.VIEWER, subject };
}

test("limit the new addresses a space shares with in a day", async () => {
    // create two notes in a person's space
    const simulation = testSimulation();
    await using objects = await TestObjectStore.open({
        packages: [notePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
        simulation,
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(notePackage);
    const first = note.reference(scope, (await alice.note.create({ scope, title: "First" })).id);
    const second = note.reference(scope, (await alice.note.create({ scope, title: "Second" })).id);

    // share the first with 99 addresses, and invite one more
    for (let index = 1; index < 100; index += 1) {
        await alice.relationship.create(share(first, `person${index}`));
    }
    await alice.invitation.create(share(first, "person100"));

    // share the second with an address that has the first, then with new ones
    await alice.relationship.create(share(second, "person1"));
    const outcomes = [
        await refusal(alice.relationship.create(share(first, "person101"))),
        await refusal(alice.relationship.touch(share(first, "person101"))),
        await refusal(alice.invitation.create(share(first, "person101"))),
    ];

    // wait for the hundredth part of a day
    await simulation.sleep(864_000);
    const later = [
        await refusal(alice.relationship.create(share(first, "person101"))),
        await refusal(alice.relationship.create(share(first, "person102"))),
    ];

    // expect each new address past the limit refused
    const refused = [
        "TOO_MANY_REQUESTS",
        "SHARE_EXHAUSTED",
        `share exceeds the limit of 100 new addresses a day in '${scope}'`,
    ];
    expect({ outcomes, later }).toEqual({
        outcomes: [refused, refused, refused],
        later: ["done", refused],
    });
});
