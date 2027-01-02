import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import {
    COVER_FOCUS,
    defineObject,
    field,
    ObjectDescription,
    ObjectFile,
    Presentation,
    tablesOf,
    presentable,
    searchable,
} from "../index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import type { Environment } from "@destack/environment";
import { testCallKey } from "@destack/object/test";
import {
    PRESENT,
    intersection,
    permission,
    principal,
    relation,
    through,
    union,
} from "@destack/access";
import { defineDatabase, Search, TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space containing the boards. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c1");

/** Boards presented by name, icon, color and cover, found by name and ordered by rank. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller().hidden(),
            name: field.string().labeled(t.context("label")`name`),
            excerpt: field
                .string()
                .optional()
                .labeled(t.context("label")`excerpt`),
            rank: field
                .integer()
                .default(0)
                .labeled(t.context("label")`rank`),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            presentable({
                subtitle: "excerpt",
                icon: true,
                color: true,
                cover: { limits: { accept: ["image/*"] } },
            }),
            searchable({ text: ["name", "excerpt"], filter: ["ownerId"], sort: ["rank"] }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["name", "icon", "color", "cover"] }),
        update: method.update({ fields: ["icon", "cover"] }),
    }),
);

/** Open a store of boards in a world, with a signed cover image. */
async function openBoards(world: Environment) {
    // migrate a database with the boards, and serve it in the space
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "board",
            ...tablesOf({
                packages: [objectPackage, { objects: { board }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([board]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: board.package },
    });

    // sign an empty image the store accepts as a cover
    const file = await ObjectFile.sign(
        { parts: [], size: 0, name: "roadmap.png", type: "image/png", image: null },
        await store.fileKey(),
    );

    return { storage, store, file };
}

test("present an object", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create a board with an icon, a color and a cover
    const { storage, store, file } = await openBoards(world);
    const created = await store
        .mutate(userContext(users.frank, spaceId, { environment: world }).access(), {
            id: RequestId.create(world),
            calls: [
                board.call("create", {
                    spaceId,
                    name: "Roadmap",
                    icon: { emoji: "🗺️" },
                    color: "cyan",
                    cover: { file, focus: 0.4 },
                }),
            ],
        })
        .then(([written]) => written);

    expect({
        stored: [created.name, created.icon, created.color, created.cover],
        presentation: board.presentation,
        search: board.search,
        indexes: board.table[TABLE]
            .constraints(storage.database.dialect)
            .flatMap((constraint) => (constraint.kind === "index" ? [constraint.name] : []))
            .toSorted(),
    }).toEqual({
        stored: ["Roadmap", { emoji: "🗺️" }, "cyan", { file, focus: 0.4 }],
        presentation: {
            title: "name",
            subtitle: "excerpt",
            icon: { field: "icon" },
            color: { field: "color" },
            cover: { field: "cover", limits: { accept: ["image/*"] } },
        },
        search: {
            text: ["name", "excerpt"],
            filter: ["ownerId"],
            sort: ["rank"],
            columns: ["ownerId", "rank"],
        },
        indexes: ["board_manager", "board_ownerId", "board_owner_id", "board_rank"],
    });
});

/** Declare a card of a body and further definition, deferred for a refusal to throw. */
function declare(definition: Record<string, unknown>) {
    return () =>
        ObjectDescription.of(
            defineObject({
                name: "card",
                plural: "cards",
                title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
                scope: space,
                fields: { body: field.json(schema.json()) },
                ...definition,
            }),
        );
}

test("replace an icon by one of another kind", async () => {
    // create a board with an emoji, and give it an icon of the set
    const world = testSimulation().environment("test");
    const { store } = await openBoards(world);
    const caller = userContext(users.frank, spaceId, { environment: world }).access();
    const mutate = async (call: ReturnType<typeof board.call>) =>
        await store.mutate(caller, { id: RequestId.create(world), calls: [call] });
    const [created] = await mutate(
        board.call("create", { spaceId, name: "Roadmap", icon: { emoji: "🗺️" } }),
    );
    const id = schema.looseObject({ id: schema.string() }).parse(created).id;
    const [updated] = await mutate(board.call("update", { spaceId, id, icon: { icon: "flag" } }));

    // find the icon alone
    expect(schema.jsonObject().parse(updated)["icon"]).toEqual({ icon: "flag" });
});

test("patch a cover in", async () => {
    // create a board and an image
    const world = testSimulation().environment("test");
    const { store } = await openBoards(world);
    const file = await ObjectFile.sign(
        {
            parts: [],
            size: 0,
            name: "roadmap.png",
            type: "image/png",
            image: { width: 8, height: 4 },
        },
        await store.fileKey(),
    );
    const caller = userContext(users.frank, spaceId, { environment: world }).access();
    const mutate = async (call: ReturnType<typeof board.call>) =>
        await store.mutate(caller, { id: RequestId.create(world), calls: [call] });
    const [created] = await mutate(board.call("create", { spaceId, name: "Roadmap" }));
    const id = schema.looseObject({ id: schema.string() }).parse(created).id;

    // patch in only a focus, then only an image
    const refused = await refusal(
        mutate(
            board.call("update", {
                spaceId,
                id,
                cover: { focus: 0.4 },
            }),
        ),
    );

    const [patched] = await mutate(board.call("update", { spaceId, id, cover: { file } }));

    // expect a refusal and a centred cover
    expect([refused, schema.looseObject({ cover: schema.unknown() }).parse(patched).cover]).toEqual(
        [
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: cover.file: invalid input: expected object, received undefined",
            ],
            { file, focus: COVER_FOCUS },
        ],
    );
});

test("remove a cover by null", async () => {
    // create a board with a cover, then clear it
    const world = testSimulation().environment("test");
    const { store, file } = await openBoards(world);
    const caller = userContext(users.frank, spaceId, { environment: world }).access();
    const mutate = async (call: ReturnType<typeof board.call>) =>
        await store.mutate(caller, { id: RequestId.create(world), calls: [call] });
    const [created] = await mutate(
        board.call("create", { spaceId, name: "Roadmap", cover: { file, focus: 0.4 } }),
    );
    const id = schema.looseObject({ id: schema.string() }).parse(created).id;
    const [cleared] = await mutate(board.call("update", { spaceId, id, cover: null }));

    // find the board without its cover
    expect(schema.jsonObject().parse(cleared)["cover"]).toBe(null);
});

test("derive PRESENT from list", () => {
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: {
                owner: field.reference(principal.user).caller().hidden(),
                title: field.string().labeled(t.context("label")`title`),
            },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
            traits: [presentable()],
        },
        (method) => ({ get: method.get(), list: method.list() }),
    );

    // derive PRESENT from the list permission
    expect([card.permissions, card.policy.definition.permissions["present"]]).toEqual([
        ["read", "write", "present", "list", "create", "delete"],
        { kind: "permission", name: "list" },
    ]);
});

test("refuse PRESENT in permissions, derivations and methods", () => {
    const definition = {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller().hidden(), title: field.string() },
    };
    const presented = {
        ...definition,
        access: { permissions: { read: relation("owner") } },
        traits: [presentable()],
    };

    // refuse each use of PRESENT as the policy builds
    expect(
        () =>
            defineObject({
                ...definition,
                access: { permissions: { read: relation("owner"), present: relation("owner") } },
            }).permissions,
    ).toThrow(
        new TypeError("object 'card' cannot declare permission 'present': only reading derives it"),
    );
    expect(
        () =>
            defineObject({
                ...presented,
                access: { permissions: { read: relation("owner"), write: permission("present") } },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.write' cannot derive from 'present': it gives nothing beyond it",
        ),
    );
    expect(
        () =>
            defineObject(presented, (method) => ({
                get: { ...method.get(), permission: "present" },
            })).permissions,
    ).toThrow(
        new TypeError("method 'card.get' cannot take permission 'present': it binds no method"),
    );

    // allow PRESENT to narrow an intersection, while refusing unions and PRESENT-only intersections
    const edge = {
        ...definition,
        fields: {
            ...definition.fields,
            left: field.reference(),
            right: field.reference(),
        },
    };
    expect(
        defineObject({
            ...edge,
            access: {
                permissions: {
                    read: intersection(through("left", "read"), through("right", PRESENT)),
                },
            },
        }).policy.definition.permissions["read"],
    ).toEqual(intersection(through("left", "read"), through("right", PRESENT)));
    expect(
        () =>
            defineObject({
                ...edge,
                access: {
                    permissions: {
                        read: intersection(through("left", PRESENT), through("right", PRESENT)),
                    },
                },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.read' cannot derive from 'present': it gives nothing beyond it",
        ),
    );
    expect(
        () =>
            defineObject({
                ...edge,
                access: {
                    permissions: {
                        read: union(through("left", "read"), through("right", PRESENT)),
                    },
                },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.read' cannot derive from 'present': it gives nothing beyond it",
        ),
    );
});

test("refuse invalid presentations", () => {
    expect(
        declare({
            fields: {
                title: field.string().labeled(t.context("label")`title`),
                color: field.string().labeled(t.context("label")`color`),
            },
            traits: [presentable()],
        }),
    ).toThrow("object 'card' cannot declare field 'color': its presentation adds it");
    expect(declare({ traits: [searchable({ sort: ["body"] })] })).toThrow(
        "object card declares body 'sort', which is not a 'sort' field",
    );
    expect(declare({ traits: [presentable({ title: "body" })] })).toThrow(
        "object 'card' presents 'body', which is not a string or a reference field",
    );
    const titled = {
        fields: { name: field.string(), body: field.json(schema.json()) },
        traits: [presentable({ title: ["name", "body"] })],
    };
    expect(declare(titled)).toThrow(
        "object 'card' takes its title from 'body', which is not a reference",
    );
    expect(declare({ traits: [presentable({ cover: { field: "body" } })] })).toThrow(
        "object 'card' presents 'body' as its cover, which is not a file field",
    );
    expect(
        declare({ traits: [presentable({ progress: { completed: "body", total: "body" } })] }),
    ).toThrow("object 'card' presents 'body' as its progress, which is not a number field");
});

test("read progress from two counts", () => {
    // count the pages read of a book
    const { presentation } = defineObject({
        name: "book",
        plural: "books",
        title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
        scope: space,
        fields: { name: field.string(), read: field.integer(), pages: field.integer() },
        traits: [presentable({ progress: { completed: "read", total: "pages" } })],
    });

    expect({
        presentation,
        started: Presentation.progress(presentation, { read: 3, pages: 12 }),
        blank: Presentation.progress(presentation, { read: 0, pages: 0 }),
    }).toEqual({
        presentation: { title: "name", progress: { completed: "read", total: "pages" } },
        started: { completed: 3, total: 12 },
        blank: undefined,
    });
});

test("read a file field as a cover, centred", async () => {
    // present a card's file field as its cover
    const { file } = await openBoards(testSimulation().environment("test"));
    const card = defineObject({
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            name: field.string().labeled(t.context("label")`name`),
            content: field.file().labeled(t.context("label")`content`),
        },
        traits: [presentable({ cover: { field: "content" } })],
    }).presentation;

    expect({
        presentation: card,
        cover: Presentation.cover(card, { name: "Roadmap", content: file }),
        none: Presentation.cover(card, { name: "Roadmap", content: null }),
    }).toEqual({
        presentation: { title: "name", cover: { field: "content" } },
        cover: { file, focus: 0.5 },
        none: undefined,
    });
});

test("present a member of a struct", () => {
    // show who a letter is from on its card, by the member's column
    const card = defineObject({
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            from: field
                .struct({ name: field.string().labeled(t.context("label")`name`, "circle-user") })
                .labeled(t.context("label")`from`),
        },
        traits: [presentable({ card: ["fromName"] })],
    });

    expect({
        presented: card.presentation.card,
        label: card.label("fromName"),
        icon: card.fieldIcon("fromName"),
        valueType: card.valueType("fromName"),
        value: card.value({ title: "Posters", from: { name: "Mira" } }, "fromName"),
        has: ["Mira", ""].map((name) => card.hasValue({ from: { name } }, "fromName")),
    }).toEqual({
        presented: ["fromName"],
        label: t.context("label")`name`,
        icon: "circle-user",
        valueType: { kind: "text", form: "plain" },
        value: "Mira",
        has: [true, false],
    });
});

test("cut the passage a search matches", () => {
    // search a long text and a plain one, the title alone, and a word that none has
    const story = defineObject({
        name: "story",
        plural: "stories",
        title: t`${plural(argument("count"), { one: "story", other: "stories" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            body: field.text().labeled(t.context("label")`body`),
            note: field.string().labeled(t.context("label")`note`),
        },
        traits: [
            presentable({ subtitle: "body" }),
            searchable({ text: ["title", "body", "note"] }),
        ],
    });
    const body = [{ text: "Monday\nSend the press kit" }];
    const row = { title: "Launch", body, note: "Call the printer" };

    expect(
        ["press", "printer", "launch", "harbour"].map((text) =>
            story.excerpt(row, Search.of(text)),
        ),
    ).toEqual([
        [{ text: "Send the press kit" }],
        [{ text: "Call the printer" }],
        undefined,
        undefined,
    ]);
});

test("title an object by the object it refers to", () => {
    // title a pin by what it pins, and a note by its own title
    const pin = defineObject({
        name: "pin",
        plural: "pins",
        title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
        scope: space,
        fields: { object: field.reference() },
        traits: [presentable({ title: "object" })],
    });
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [presentable()],
    });

    // title a shape by its label, else by the object its kind embeds
    const shape = defineObject({
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        fields: {
            label: field.string().labeled(t.context("label")`label`),
            form: field.variant({
                box: { title: t.context("option")`Box`, members: {} },
                embed: {
                    title: t.context("option")`Embed`,
                    members: { object: field.reference().labeled(t.context("label")`object`) },
                },
            }),
        },
        traits: [presentable({ title: ["label", "form.object"] })],
    });

    // title a guest by whoever or whatever its kind refers to
    const guest = defineObject({
        name: "guest",
        plural: "guests",
        title: t`${plural(argument("count"), { one: "guest", other: "guests" })}`,
        scope: space,
        fields: {
            who: field.variant({
                person: {
                    title: t.context("option")`Person`,
                    members: { person: field.subject().labeled(t.context("label")`person`) },
                },
                thing: {
                    title: t.context("option")`Thing`,
                    members: { object: field.reference().labeled(t.context("label")`object`) },
                },
            }),
        },
        traits: [presentable({ title: "who" })],
    });
    const person = principal.user.reference(
        "universe",
        "user-01996ab0-0000-7000-8000-000000000003",
    );
    const target = note.reference(
        "space-01996ab0-0000-7000-8000-000000000001",
        "note-01996ab0-0000-7000-8000-000000000002",
    );
    const embed = { kind: "embed", object: target };

    expect({
        types: [pin, note, shape].map((type) => type.titledBy),
        pin: pin.titleReference({ object: target }),
        note: note.titleReference({ title: "" }),
        embed: shape.titleReference({ label: "", form: embed }),
        labeled: shape.titleReference({ label: "Plan", form: embed }),
        box: shape.titleReference({ label: "", form: { kind: "box" } }),
        person: guest.titleReference({ who: { kind: "person", person } }),
        thing: guest.titleReference({ who: { kind: "thing", object: target } }),
    }).toEqual({
        types: ["object", undefined, undefined],
        pin: target,
        note: undefined,
        embed: target,
        labeled: undefined,
        box: undefined,
        person,
        thing: target,
    });
});

/** Declare a letter with a byline of one of its fields. */
function letter(byline: string) {
    return defineObject({
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            sender: field.string().labeled(t.context("label")`sender`),
            author: field.reference().labeled(t.context("label")`author`),
            assignee: field.subject().labeled(t.context("label")`assignee`),
            rank: field.integer().labeled(t.context("label")`rank`),
        },
        traits: [presentable({ byline })],
    });
}

test("say who an object is from", () => {
    // read the byline of a text, an object and a person
    expect(["sender", "author", "assignee"].map((name) => letter(name).presentation)).toEqual([
        { title: "title", byline: "sender" },
        { title: "title", byline: "author" },
        { title: "title", byline: "assignee" },
    ]);

    // refuse a number and an unknown field
    expect(() => letter("rank").presentation).toThrow(
        new TypeError(
            "object 'letter' presents 'rank' as its byline, which is not a string, a person or a reference field",
        ),
    );
    expect(() => letter("from").presentation).toThrow(
        new TypeError(
            "object 'letter' presents 'from' as its byline, which is not a string, a person or a reference field",
        ),
    );
});
