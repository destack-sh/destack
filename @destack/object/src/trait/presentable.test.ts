import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import {
    defineObject,
    field,
    ObjectDescription,
    ObjectFile,
    tablesOf,
    presentable,
    searchable,
} from "../index.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import type { Environment } from "@destack/environment";
import { testCallKey } from "@destack/object/test";
import {
    DESCRIBE,
    intersection,
    permission,
    principal,
    relation,
    through,
    union,
} from "@destack/access";
import { defineDatabase, TABLE } from "@destack/db";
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
            owner: field.reference(principal.user).caller(),
            name: field.string(),
            excerpt: field.string().optional(),
            rank: field.integer().default(0),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [
            presentable({
                subtitle: "excerpt",
                icon: true,
                color: true,
                cover: { accept: ["image/*"] },
            }),
            searchable({ text: ["name", "excerpt"], filter: ["ownerId"], sort: ["rank"] }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["name", "icon", "color", "cover"] }),
        update: method.update({ fields: ["cover"] }),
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
        indexes: ["board_manager", "board_ownerId", "board_rank"],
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

test("refuse a cover patched without its focus", async () => {
    // create a board without a cover, then patch in only its image, a sized one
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
    const patched = await refusal(
        mutate(
            board.call("update", {
                spaceId,
                id,
                cover: { file },
            }),
        ),
    );

    // refuse the merged cover as invalid input, naming the missing focus
    expect(patched).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        "invalid input: cover.focus: invalid input: expected number, received undefined",
    ]);
});

test("derive DESCRIBE from read", () => {
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller(), title: field.string() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
            traits: [presentable()],
        },
        (method) => ({ get: method.get(), list: method.list() }),
    );

    // derive DESCRIBE from the read permission
    expect([card.permissions, card.policy.definition.permissions["describe"]]).toEqual([
        ["read", "write", "describe", "list", "create", "delete"],
        { kind: "permission", name: "read" },
    ]);
});

test("refuse DESCRIBE in permissions, derivations and methods", () => {
    const definition = {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
    };
    const presented = {
        ...definition,
        access: { permissions: { read: relation("owner") } },
        traits: [presentable()],
    };

    // refuse each use of DESCRIBE as the policy builds
    expect(
        () =>
            defineObject({
                ...definition,
                access: { permissions: { read: relation("owner"), describe: relation("owner") } },
            }).permissions,
    ).toThrow(
        new TypeError(
            "object 'card' cannot declare permission 'describe': only reading derives it",
        ),
    );
    expect(
        () =>
            defineObject({
                ...presented,
                access: { permissions: { read: relation("owner"), write: permission("describe") } },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.write' cannot derive from 'describe': it gives nothing beyond it",
        ),
    );
    expect(
        () =>
            defineObject(presented, (method) => ({
                get: { ...method.get(), permission: "describe" },
            })).permissions,
    ).toThrow(
        new TypeError("method 'card.get' cannot take permission 'describe': it binds no method"),
    );

    // allow DESCRIBE to narrow an intersection, while refusing unions and DESCRIBE-only intersections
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
                    read: intersection(through("left", "read"), through("right", DESCRIBE)),
                },
            },
        }).policy.definition.permissions["read"],
    ).toEqual(intersection(through("left", "read"), through("right", DESCRIBE)));
    expect(
        () =>
            defineObject({
                ...edge,
                access: {
                    permissions: {
                        read: intersection(through("left", DESCRIBE), through("right", DESCRIBE)),
                    },
                },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.read' cannot derive from 'describe': it gives nothing beyond it",
        ),
    );
    expect(
        () =>
            defineObject({
                ...edge,
                access: {
                    permissions: {
                        read: union(through("left", "read"), through("right", DESCRIBE)),
                    },
                },
            }).permissions,
    ).toThrow(
        new TypeError(
            "permission 'card.read' cannot derive from 'describe': it gives nothing beyond it",
        ),
    );
});

test("refuse invalid presentations", () => {
    expect(
        declare({
            fields: { title: field.string(), color: field.string() },
            traits: [presentable()],
        }),
    ).toThrow("object 'card' cannot declare field 'color': its presentation adds it");
    expect(declare({ traits: [searchable({ sort: ["body"] })] })).toThrow(
        "object card declares body 'sort', which is not a 'sort' field",
    );
    expect(declare({ traits: [presentable({ title: "body" })] })).toThrow(
        "object 'card' presents 'body', which is not a string or a reference field",
    );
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
        fields: { title: field.string() },
        traits: [presentable()],
    });

    expect([pin.titledBy, note.titledBy]).toEqual(["object", undefined]);
});
