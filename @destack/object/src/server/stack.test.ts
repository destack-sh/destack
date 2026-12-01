import { testSimulation, serversOf, testEvents, TestObjectStore } from "../test/index.ts";
import { expect, onTestFinished, refusal, test, single } from "@destack/test";
import { TestDatabase } from "@destack/db/test";
import { defineDatabase, eq } from "@destack/db";
import { testCallKey } from "@destack/object/test";
import {
    anyone,
    principal,
    Caller,
    Manager,
    contained,
    relation,
    through,
    none,
    union,
    accessRole,
} from "@destack/access";
import { Identifier, schema, present, type JsonObject } from "@destack/schema";
import { ObjectReference, Scope, Subject, RequestId } from "@destack/sync";
import {
    StackTarget,
    defineObject,
    field,
    nested,
    ObjectPolicy,
    type ObjectType,
    tablesOf,
    archivable,
    controlled,
    provisioned,
    recoverable,
} from "../index.ts";
import { type StackOptions, Stack, ObjectStore } from "./index.ts";
import { objectDatabase, label, note, task } from "../../tests/fixture/schema.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { argument, plural, t } from "@destack/locale";
import type { Environment } from "@destack/environment";
import type { DatabaseConnection } from "@destack/db/database";
import { installation } from "../test/installed.ts";
import { defineKind } from "@destack/package";
import { ObjectDescription } from "../object/description.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";

/** The space the stack declares in. */
const spaceId = schema.identifier("space").parse(`space-01996ab0-0000-7000-8000-00000000a00c`);

/** Stickers a stack declares by name. */
const sticker = defineObject(
    {
        name: "sticker",
        plural: "stickers",
        title: t`${plural(argument("count"), { one: "Sticker", other: "Stickers" })}`,
        scope: space,
        fields: { name: field.string(), color: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write", { fields: ["name", "color"] }),
        get: method.get("write"),
    }),
);

/** Stamps a stack declares, each on the sticker its parent reference refers to by name. */
const stamp = defineObject(
    {
        name: "stamp",
        plural: "stamps",
        title: t`${plural(argument("count"), { one: "Stamp", other: "Stamps" })}`,
        scope: space,
        fields: { mark: field.string() },
        access: {
            permissions: ["write"],
        },
        traits: [nested({ in: sticker, delete: "restrict", add: "write" })],
    },
    (method) => ({
        create: method.create("write", { fields: ["mark"] }),
        get: method.get("write"),
    }),
);

/** Markers a stack declares on a sticker it declares by name or selects by identifier. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "Marker", other: "Markers" })}`,
        scope: space,
        fields: { sticker: field.reference(() => sticker), note: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write", { fields: ["sticker", "note"] }),
        get: method.get("write"),
    }),
);

/** Badges a stack declares, each of a subject and placed on an object. */
const badge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "Badge", other: "Badges" })}`,
        scope: space,
        fields: {
            holder: field.json(StackTarget.on(Subject, () => "subject")),
            place: field.json(StackTarget.on(ObjectReference, () => "object")),
        },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write", { fields: ["holder", "place"] }),
        get: method.get("write"),
    }),
);

/** Seals a stack declares after every other type, as bindings are. */
const seal = defineObject(
    {
        name: "seal",
        plural: "seals",
        title: t`${plural(argument("count"), { one: "Seal", other: "Seals" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: ["write"],
        },
    },
    (method) => ({
        create: method.create("write", { fields: ["name"] }),
        get: method.get("write"),
    }),
).implement({ declaration: { after: "every" } });

/** Crates whose policy the stack knows but whose records it neither applies nor reads. */
const crate = defineObject({
    name: "crate",
    plural: "crates",
    title: t`${plural(argument("count"), { one: "Crate", other: "Crates" })}`,
    scope: space,
    fields: { size: field.integer() },
    access: {
        permissions: ["write"],
    },
});

/** The installation and package declaring the records. */
const manager = Manager.schema.omit({ name: true }).parse({
    installationId: "installation-01996ab0-0000-7000-8000-000000000001",
    packageId: "package-01996ab0-0000-7000-8000-000000000002",
});

test("declare records in reference order", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // open the space over a database with the declared types' tables
    const types = [badge, seal, stamp, marker, sticker];
    const tables = [...objectDatabase.tables, ...[...types, crate].flatMap((type) => type.tables)];
    const storage = await TestDatabase.create(defineDatabase({ name: "main", tables }), {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([...types, crate]),
        policies: [space],
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: sticker.package },
    });
    let applied: StackOptions["applied"] = {};
    const apply = async (document: StackOptions["document"]) => {
        // apply the document against the one applied last
        const plan = await new Stack({
            database,
            isHome: false,
            objects: types,
            policies: [crate.policy],
            manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied,
            store,
        }).apply(world.clock.now());
        applied = document;

        return plan;
    };

    // declare a sticker, then a stamp, markers and badges of each subject form on it
    const red = { color: "#f00" };
    await apply({ stickers: { red } });
    const [redSticker] = await database.snapshot().read(sticker.table).findMany();
    const user = Identifier.create("user", world);
    const crateId = Identifier.create("crate", world);
    await apply({
        stickers: { red },
        seals: { wax: {} },
        stamps: { first: { parent: "red", mark: "x" } },
        markers: {
            named: { sticker: "red", note: "by name" },
            selected: { sticker: { id: redSticker?.id }, note: "by id" },
        },
        badges: {
            person: { holder: { id: user } },
            declared: {
                holder: { kind: "sticker", name: "red" },
                place: { kind: "sticker", name: "red" },
            },
            related: { holder: { kind: "sticker", name: "red", relation: "write" } },
            sealed: { holder: { anyone: true }, place: { kind: "seal", name: "wax" } },
            scoped: { holder: { scope: "self", relation: "write" } },
            everyone: { holder: { anyone: true } },
            crated: { holder: { id: crateId } },
        },
    });

    // fill the sticker's name from its declaration's name, and resolve each reference
    const read = database.snapshot();
    const spaceObject = await Scope.object(read, spaceId);
    const tagObject = {
        packageId: sticker.package.id,
        type: "sticker",
        scope: spaceId,
        id: redSticker?.id,
    };
    const [wax] = await read.read(seal.table).findMany();
    const sealObject = {
        packageId: seal.package.id,
        type: "seal",
        scope: spaceId,
        id: wax?.id,
    };
    expect({
        stickers: (await read.read(sticker.table).findMany()).map((row) => [row.name, row.color]),
        stamps: (await read.read(stamp.table).findMany()).map((row) => [
            row.managerName,
            row.parent.id === redSticker?.id,
        ]),
        markers: (await read.read(marker.table).findMany())
            .map((row) => [row.managerName, row.sticker.id === redSticker?.id, row.note])
            .toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
        badges: Object.fromEntries(
            (await read.read(badge.table).findMany()).map((row): [string, unknown] => [
                String(row.managerName),
                [row.holder, row.place],
            ]),
        ),
    }).toEqual({
        stickers: [["red", "#f00"]],
        stamps: [["first", true]],
        markers: [
            ["named", true, "by name"],
            ["selected", true, "by id"],
        ],
        badges: {
            person: [principal.user.reference(Scope.universe.id, user), spaceObject],
            declared: [tagObject, tagObject],
            related: [{ ...tagObject, relation: "write" }, spaceObject],
            scoped: [{ ...spaceObject, relation: "write" }, spaceObject],
            everyone: [
                { packageId: anyone.package.id, type: "anyone", scope: "*", id: "*" },
                spaceObject,
            ],
            sealed: [
                { packageId: anyone.package.id, type: "anyone", scope: "*", id: "*" },
                sealObject,
            ],
            crated: [crate.reference(spaceId, crateId), spaceObject],
        },
    });

    // reapply the same document, each record and its references unchanged
    expect((await apply(applied)).steps).toEqual([]);

    // refuse an unknown name, an unknown identifier of an applied type and a scoped global principal
    const missing = Identifier.create("sticker", world);
    const refused = async (document: StackOptions["document"]) =>
        await refusal(apply({ stickers: { red }, ...document }));
    expect([
        await refused({ markers: { lost: { sticker: "blue", note: "x" } } }),
        await refused({ badges: { lost: { holder: { id: missing } } } }),
        await refused({ badges: { lost: { holder: { id: redSticker?.id, scope: "enclosing" } } } }),
        await refused({ badges: { lost: { holder: { id: user, scope: "self" } } } }),
    ]).toEqual([
        ["BAD_REQUEST", "DECLARATION_INVALID", "sticker 'blue' is invalid: it is unknown"],
        ["BAD_REQUEST", "DECLARATION_INVALID", `sticker '${missing}' is invalid: it is unknown`],
        [
            "BAD_REQUEST",
            "DECLARATION_INVALID",
            `sticker '${redSticker?.id}' is invalid: it is unknown`,
        ],
        [
            "BAD_REQUEST",
            "DECLARATION_INVALID",
            `user '${user}' is invalid: it is global and has no scope`,
        ],
    ]);
});

/** Cards stacks declare by name, which their owners also write directly. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), title: field.string() },
        access: {
            permissions: { write: relation("owner") },
        },
    },
    (method) => ({ create: method.create("write") }),
);

/** Serve the declared objects over a database, applying their records. */
async function serve(
    world: Environment,
    database: DatabaseConnection,
    release?: ObjectStore["release"],
): Promise<ObjectStore> {
    return await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        ...(release === undefined ? {} : { release }),
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([label, note, task]),
        policies: [space],
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: note.package },
    });
}

test("read releases while applying", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );

    // resolve each note through a release that reads the notes, then refuses
    const objects = [
        note.implement({
            declaration: {
                resolve: async (_name, declared, plan) => {
                    await plan.release(manager.packageId);

                    return declared;
                },
            },
        }),
    ];
    const applied = new Stack({
        database,
        isHome: false,
        objects,
        manager: manager,
        as: spacePrincipal(spaceId),
        declarer: () => Caller.of(spacePrincipal(spaceId)),
        scope: spaceId,
        document: { notes: { one: { title: "first" } } },
        applied: {},
        store: await serve(world, database, async (view) => {
            await view.read(note.table).findMany();
            throw new TypeError("no release in this test");
        }),
    }).apply(world.clock.now());

    // refuse with the release's failure instead of waiting behind the step's transaction
    await expect(applied).rejects.toThrow(new TypeError("no release in this test"));
});

test("apply in dependency order", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const objects = [
        // list labels before notes
        label.implement({
            declaration: {
                // wait on a label whose text is not ready yet
                resolve: async (_name, declared, plan) => {
                    if (declared.text === "later") {
                        plan.wait("label soon is not ready yet", label, { text: "ready" });
                    }

                    return declared;
                },
            },
        }),
        note,
    ];
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await serve(world, database);
    let applied: JsonObject = {};
    const apply = async (document: JsonObject) => {
        // apply the document against the one applied last
        const plan = await new Stack({
            database,
            isHome: false,
            objects,
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied,
            store,
        }).apply(world.clock.now());
        applied = document;

        return plan;
    };
    const titles = async () =>
        (await database.select().from(note.table).orderBy(note.table.managerName)).map((row) => [
            row.managerName,
            row.title,
        ]);

    // create notes before the labels referencing them
    expect(
        await apply({
            notes: { one: { title: "first" }, two: { title: "second" } },
            labels: { urgent: { note: "one", text: "urgent" } },
        }),
    ).toEqual({
        steps: [
            { action: "create", target: "note/one", risk: "safe", detail: "declare" },
            { action: "create", target: "note/two", risk: "safe", detail: "declare" },
            { action: "create", target: "label/urgent", risk: "safe", detail: "declare" },
        ],
    });

    // reject collections no object reads and references to undeclared objects
    expect(await refusal(apply({ tags: {} }))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "DECLARATION_BROKEN",
        "this server cannot apply 'tags'",
    ]);
    expect(
        await refusal(apply({ notes: {}, labels: { stray: { note: "missing", text: "stray" } } })),
    ).toEqual(["BAD_REQUEST", "DECLARATION_INVALID", "note 'missing' is invalid: it is unknown"]);

    // defer a waiting declaration, writing the others of its type and retiring nothing
    expect(
        await apply({
            notes: { one: { title: "renamed" }, two: { title: "second" } },
            labels: { soon: { note: "one", text: "later" }, now: { note: "two", text: "now" } },
        }),
    ).toEqual({
        steps: [
            {
                action: "update",
                target: "note/one",
                risk: "safe",
                detail: "change declared fields",
                fields: { title: { before: "first", after: "renamed" } },
            },
            { action: "create", target: "label/now", risk: "safe", detail: "declare" },
        ],
        deferred: "label soon is not ready yet",
    });

    // release one note and retire labels before notes, keeping it
    expect(await apply({ released: ["notes/two"] })).toEqual({
        steps: [
            { action: "delete", target: "label/urgent", risk: "destructive", detail: "retire" },
            { action: "delete", target: "label/now", risk: "destructive", detail: "retire" },
            { action: "delete", target: "note/one", risk: "destructive", detail: "retire" },
        ],
    });
    expect(await titles()).toEqual([[null, "second"]]);
});

test("plan nothing for unchanged documents", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await serve(world, database);
    const document = {
        notes: { one: { title: "first", labels: { team: "design" } } },
        labels: { urgent: { note: "one", text: "urgent" } },
    };
    const apply = (applied: JsonObject) =>
        new Stack({
            database,
            isHome: false,
            objects: [label, note],
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied,
            store,
        }).apply(world.clock.now());

    // create once, then plan nothing for the same document
    await apply({});
    expect(await apply(document)).toEqual({ steps: [] });
});

/** Vaults of a space, a resource kind only an installed package provisions. */
const vault = defineObject({
    name: "vault",
    plural: "vaults",
    title: t`${plural(argument("count"), { one: "Vault", other: "Vaults" })}`,
    scope: space,
    fields: {},
    traits: [
        provisioned({
            kind: defineKind({ name: "vault", provisioned: { spec: schema.object({}) } }),
        }),
    ],
});

test("place uncollected collections", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );

    // declare a note the store serves and a vault only an installed package does
    const apply = async (
        installing?: () => Promise<{
            readonly types: readonly ObjectType[];
            readonly isPending: boolean;
        }>,
    ) =>
        new Stack({
            database,
            isHome: false,
            objects: [note],
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document: { notes: { draft: { title: "Draft" } }, vaults: { secrets: {} } },
            applied: {},
            store: await serve(world, database),
            ...(installing === undefined
                ? {}
                : {
                      installing,
                      installed: () => ({ object: note, condition: { scope: spaceId } }),
                  }),
        }).apply(world.clock.now());

    // refuse the vaults without installed types, then plan them under the installed vault type
    const refused = await refusal(apply());
    const planned = await apply(async () => ({ types: [vault], isPending: false }));
    expect([refused, planned]).toEqual([
        ["INTERNAL_SERVER_ERROR", "DECLARATION_BROKEN", "this server cannot apply 'vaults'"],
        {
            steps: [
                { action: "create", target: "note/draft", risk: "safe", detail: "declare" },
                { action: "create", target: "vault/secrets", risk: "safe", detail: "declare" },
            ],
            deferred: "vaults wait for the store to serve their types",
        },
    ]);
});

test("refuse unlistable aggregates", () => {
    // maintain a count of books on shelves everyone related reads
    const shelf = defineObject({
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "Shelf", other: "Shelves" })}`,
        scope: space,
        fields: { bookCount: field.count() },
        access: {
            relations: { reader: { subjects: [principal.user] } },
            permissions: { read: relation("reader") },
        },
    });
    const book = (read: ReturnType<typeof union>) =>
        defineObject({
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "Book", other: "Books" })}`,
            scope: space,
            fields: { title: field.string().default("") },
            aggregates: { bookCount: { function: "count" } },
            access: {
                relations: { owner: { subjects: [principal.user] } },
                permissions: { read },
            },
            traits: [nested({ in: shelf, add: "read" })],
        });

    // count books every shelf reader lists, and refuse books only their owners list
    expect(book(union(relation("owner"), through("parent", "read"))).name).toBe("book");
    expect(() => ObjectDescription.of(book(union(relation("owner"))))).toThrow(
        new TypeError(
            "aggregate 'bookCount' of 'book' counts rows that readers of 'shelf' may not list: list them through parent 'read'",
        ),
    );
});

test("complete reference scopes", async () => {
    // keep a ticket's place, moved by a method taking a place's name under the same name
    const world = testSimulation().environment("test");
    const ticket = defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "Ticket", other: "Tickets" })}`,
            scope: space,
            fields: { place: field.reference(space).optional() },
            access: {
                relations: { owner: { subjects: [principal.user] } },
                permissions: { read: relation("owner"), write: relation("owner") },
            },
        },
        (method) => ({
            create: method.create("write", { fields: ["place"] }),
            move: method.mutation({
                title: t`Move`,
                permission: "write",
                input: schema.object({
                    /** The new place's name. */
                    place: schema.object({ name: schema.string() }),
                }),
            }),
        }),
    );

    // store the space a ticket is placed in
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );

    // complete the place's scope, refuse an unknown place, and leave the move's own place
    const view = database.snapshot();
    const unknown = Identifier.create("space", world);
    expect([
        await ticket.resolve("create", { place: { id: spaceId } }, spaceId, view),
        await refusal(ticket.resolve("create", { place: { id: unknown } }, spaceId, view)),
        await ticket.resolve("move", { place: { name: "Lobby" } }, spaceId, view),
    ]).toEqual([
        { place: { id: spaceId, scope: Scope.universe.id } },
        ["NOT_FOUND", "REFERENCE_NOT_FOUND", `space '${unknown}' not found`],
        { place: { name: "Lobby" } },
    ]);
});

test("refuse universe containment grants", () => {
    // declare the scope type, deciding by its row's containment, and refuse the record
    expect(ledger(true).name).toBe("ledger");
    expect(() => ObjectDescription.of(ledger(false))).toThrow(
        new TypeError(
            "object 'ledger' is in the universe, which has no principals: contained() in its 'read' permission allows no one",
        ),
    );
});

test("refuse self-dependent declarations", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // declare notes and labels depending on each other, with a third type depending on every other
    const objects = [
        label,
        note.implement({ declaration: { after: [label] } }),
        task.implement({ declaration: { after: "every" } }),
    ];

    // report the cycle instead of overflowing the stack
    const storage = await TestDatabase.create(
        tablesOf({ packages: [objectPackage], follows: [], tables: [] }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const store = await serve(world, storage.database);
    expect(
        await refusal(
            () =>
                new Stack({
                    database: storage.database,
                    isHome: false,
                    objects,
                    manager: manager,
                    as: spacePrincipal(spaceId),
                    declarer: () => Caller.of(spacePrincipal(spaceId)),
                    scope: spaceId,
                    document: {
                        notes: { first: { title: "First" } },
                        labels: { urgent: { note: "first", text: "Urgent" } },
                    },
                    applied: {},
                    store,
                }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DECLARATION_INVALID",
        "declaration collection 'labels' is invalid: its declarations depend on themselves",
    ]);
});

test("adopt and release records", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { card }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([card]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: card.package },
    });

    // write two cards directly as alice
    const context = userContext(users.alice, spaceId, { environment: world });
    const create = (title: string) =>
        store
            .mutate(context.access(), {
                id: RequestId.create(world),
                calls: [card.call("create", { spaceId: spaceId, title })],
            })
            .then(([written]) => written);
    const [first, second] = [await create("Draft"), await create("Notes")];
    let last: JsonObject = {};
    const apply = async (document: JsonObject, declaring = manager) => {
        // apply the document against the one applied last
        const plan = await new Stack({
            database,
            isHome: false,
            objects: [card],
            manager: declaring,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied: last,
            store,
        }).apply(world.clock.now());
        last = document;

        return plan;
    };
    const read = async (id: typeof first.id) =>
        single(await database.select().from(card.table).where(eq(card.table.id, id)));

    // adopt the first card under its declaration's name, rewriting it with the declared values
    const welcome = { cards: { welcome: { title: "Welcome" } } };
    const applied = await apply({ ...welcome, adopted: { "cards/welcome": first.id } });
    const adopted = await read(first.id);

    // apply the same document again without writing the adopted card
    await apply({ ...welcome, adopted: { "cards/welcome": first.id } });
    const again = await read(first.id);

    // refuse adopting a second card into the declaration, and the first into another stack's
    const other = {
        ...manager,
        installationId: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-000000000009"),
    };
    const refusals = [
        await refusal(apply({ ...welcome, adopted: { "cards/welcome": second.id } })),
        await refusal(
            apply(
                { cards: { mine: { title: "Mine" } }, adopted: { "cards/mine": first.id } },
                other,
            ),
        ),
        await refusal(apply({ ...welcome, adopted: { "cards/other": second.id } })),
        await refusal(apply({ ...welcome, released: ["cards/welcome"] })),
    ];

    // release the first card, keeping it, then adopt it back into its declaration
    await apply({ released: ["cards/welcome"] });
    const released = await read(first.id);
    await apply({ released: ["cards/welcome"] });
    const releasedAgain = await read(first.id);
    await apply({ ...welcome, adopted: { "cards/welcome": first.id } });
    const readopted = await read(first.id);
    expect({
        applied,
        adopted: [adopted.managerName, adopted.detachedAt, adopted.title],
        again: again.revision - adopted.revision,
        refusals,
        released: [released.managerName, released.detachedAt === null, released.title],
        releasedRevisions: [
            released.revision - again.revision,
            releasedAgain.revision - released.revision,
        ],
        readopted: [readopted.managerName, readopted.detachedAt],
    }).toEqual({
        applied: {
            steps: [
                {
                    action: "update",
                    target: "card/welcome",
                    risk: "safe",
                    detail: "change declared fields",
                    fields: { title: { before: "Draft", after: "Welcome" } },
                },
            ],
        },
        adopted: ["welcome", null, "Welcome"],
        again: 0,
        refusals: [
            [
                "BAD_REQUEST",
                "DECLARATION_INVALID",
                "card 'welcome' is invalid: it already declares another record",
            ],
            [
                "BAD_REQUEST",
                "DECLARATION_INVALID",
                `card '${first.id}' is invalid: another declaration manages it`,
            ],
            [
                "BAD_REQUEST",
                "DECLARATION_INVALID",
                `card 'other' is invalid: it adopts '${second.id}' but does not declare 'other'`,
            ],
            [
                "BAD_REQUEST",
                "DECLARATION_INVALID",
                "card 'welcome' is invalid: it is both declared and released",
            ],
        ],
        released: [null, true, "Welcome"],
        releasedRevisions: [1, 0],
        readopted: ["welcome", null],
    });
});

test("detach and attach a note", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await serve(world, database);
    let last: JsonObject = {};
    const apply = async (document: JsonObject) => {
        // apply the document against the one applied last
        const plan = await new Stack({
            database,
            isHome: false,
            objects: [note],
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied: last,
            store,
        }).apply(world.clock.now());
        last = document;

        return plan;
    };
    const notes = async () =>
        (await database.select().from(note.table)).map((row) => [
            row.managerName,
            row.detachedAt === null,
            row.title,
        ]);
    const call = async (name: "detach" | "attach", id: string) =>
        await store.mutate(store.as(note), {
            id: RequestId.create(world),
            calls: [note.call(name, note.target({ scope: spaceId, id }))],
        });

    // declare the note, then detach it
    await apply({ notes: { welcome: { title: "Welcome" } } });
    const declared = single(await database.select().from(note.table));
    await call("detach", declared.id);
    const detached = await notes();

    // leave the detached note as its declaration changes
    const left = await apply({ notes: { welcome: { title: "Hello" } } });
    const kept = await notes();

    // attach it again and update it to the declared title on the next apply
    await call("attach", declared.id);
    const updated = await apply({ notes: { welcome: { title: "Hello" } } });
    expect({ detached, left, kept, updated, notes: await notes() }).toEqual({
        detached: [["welcome", false, "Welcome"]],
        left: { steps: [] },
        kept: [["welcome", false, "Welcome"]],
        updated: {
            steps: [
                {
                    action: "update",
                    target: "note/welcome",
                    risk: "safe",
                    detail: "change declared fields",
                    fields: { title: { before: "Welcome", after: "Hello" } },
                },
            ],
        },
        notes: [["welcome", true, "Hello"]],
    });
});

test("detach and attach a field", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await serve(world, database);
    let last: JsonObject = {};
    const apply = async (document: JsonObject) => {
        // apply the document against the one applied last
        const plan = await new Stack({
            database,
            isHome: false,
            objects: [note],
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied: last,
            store,
        }).apply(world.clock.now());
        last = document;

        return plan;
    };
    const notes = async () =>
        (await database.select().from(note.table)).map((row) => [
            row.managerName,
            row.detachedAt === null,
            row.detachedFields,
            row.title,
        ]);
    const call = async (name: "detach" | "attach", id: string) =>
        await store.mutate(store.as(note), {
            id: RequestId.create(world),
            calls: [
                note.call(name, {
                    ...note.target({ scope: spaceId, id }),
                    fields: ["title"],
                }),
            ],
        });

    // declare the note, detach its title, and change it as a caller
    await apply({ notes: { welcome: { title: "Welcome" } } });
    const declared = single(await database.select().from(note.table));
    await call("detach", declared.id);
    await store.mutate(store.as(note), {
        id: RequestId.create(world),
        calls: [
            note.call("update", {
                ...note.target({ scope: spaceId, id: declared.id }),
                title: "Mine",
            }),
        ],
    });
    const detached = await notes();

    // keep the detached title as its declaration changes
    const left = await apply({ notes: { welcome: { title: "Hello" } } });
    const kept = await notes();

    // attach the title and apply the declared one
    await call("attach", declared.id);
    const updated = await apply({ notes: { welcome: { title: "Hello" } } });
    expect({ detached, left, kept, updated, notes: await notes() }).toEqual({
        detached: [["welcome", true, ["title"], "Mine"]],
        left: { steps: [] },
        kept: [["welcome", true, ["title"], "Mine"]],
        updated: {
            steps: [
                {
                    action: "update",
                    target: "note/welcome",
                    risk: "safe",
                    detail: "change declared fields",
                    fields: { title: { before: "Mine", after: "Hello" } },
                },
            ],
        },
        notes: [["welcome", true, [], "Hello"]],
    });
});

/** Boards stacks declare, trashed on retiring and replaced when their size changes. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "Board", other: "Boards" })}`,
        scope: space,
        fields: { title: field.string(), size: field.integer() },
        access: {
            permissions: ["write"],
        },
        traits: [recoverable({ within: { days: 1 }, by: "write" })],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write", { fields: ["title"] }),
    }),
);

/** Badges stacks declare, archived on retiring. */
const stackBadge = defineObject(
    {
        name: "badge",
        plural: "badges",
        title: t`${plural(argument("count"), { one: "Badge", other: "Badges" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: ["write"],
        },
        traits: [archivable({ by: "write" })],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write", { fields: ["title"] }),
    }),
);

test("restore declared records", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const boards = board.implement({ declaration: {} });
    const badges = stackBadge.implement({ declaration: { retire: "archived" } });
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { board, badge: stackBadge }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await openSpace(database, world, spaceId);
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([boards, badges]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: board.package },
    });
    let last: JsonObject = {};
    const apply = async (document: JsonObject) => {
        // apply the document against the one applied last, listing each step's action and fields
        const plan = await new Stack({
            database,
            isHome: false,
            objects: [boards, badges],
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied: last,
            store,
        }).apply(world.clock.now());
        last = document;

        return plan.steps.map((step) => [
            step.action,
            step.target,
            step.risk,
            Object.keys(step.fields ?? {}),
        ]);
    };
    const rows = async () => ({
        boards: (await database.select().from(board.table).orderBy(board.table.id)).map((row) => [
            row.size,
            row.deletedAt === null,
        ]),
        badges: (await database.select().from(stackBadge.table).orderBy(stackBadge.table.id)).map(
            (row) => [row.title, row.archivedAt === null],
        ),
    });

    // declare a board and a badge, then retire the board to the trash
    const declared = {
        boards: { main: { title: "Main", size: 3 } },
        badges: { gold: { title: "Gold" } },
    };
    await apply(declared);
    const retired = await apply({ badges: declared.badges });

    // restore the board on the next apply, then replace it for a new size
    const restored = await apply(declared);
    const replaced = await apply({ ...declared, boards: { main: { title: "Main", size: 4 } } });
    const afterReplace = await rows();

    // archive the badge once undeclared, then unarchive it once declared again
    const archived = await apply({ boards: { main: { title: "Main", size: 4 } } });
    const archivedRows = await rows();
    const unarchived = await apply({ ...declared, boards: { main: { title: "Main", size: 4 } } });
    expect({
        retired,
        restored,
        replaced,
        afterReplace,
        archived,
        archivedRows,
        unarchived,
        final: await rows(),
    }).toEqual({
        retired: [["delete", "board/main", "destructive", []]],
        restored: [["restore", "board/main", "safe", ["deletedAt"]]],
        replaced: [["replace", "board/main", "destructive", ["size"]]],
        afterReplace: {
            boards: [
                [3, false],
                [4, true],
            ],
            badges: [["Gold", true]],
        },
        archived: [["update", "badge/gold", "safe", []]],
        archivedRows: {
            boards: [
                [3, false],
                [4, true],
            ],
            badges: [["Gold", false]],
        },
        unarchived: [["update", "badge/gold", "safe", ["archivedAt"]]],
        final: {
            boards: [
                [3, false],
                [4, true],
            ],
            badges: [["Gold", true]],
        },
    });
});

/** Declare a universe ledger, a scope or a record, readable by contained spaces. */
function ledger(isScope: boolean) {
    return defineObject({
        name: "ledger",
        plural: "ledgers",
        title: t`${plural(argument("count"), { one: "Ledger", other: "Ledgers" })}`,
        scope: "universe",
        ...(isScope ? { isScope } : {}),
        fields: { title: field.string().default("") },
        access: {
            permissions: { read: union(relation("owner"), contained(principal.space)) },
            relations: { owner: { subjects: [principal.user] } },
        },
    });
}

test("refuse duplicate routes", () => {
    // declare a second update beside the first, both at the object's path
    expect(() =>
        ObjectDescription.of(
            defineObject(
                {
                    name: "memo",
                    plural: "memos",
                    title: t`${plural(argument("count"), { one: "Memo", other: "Memos" })}`,
                    scope: space,
                    fields: { title: field.string() },
                    access: {
                        permissions: ["read", "write"],
                    },
                },
                (method) => ({
                    update: method.update("write", { fields: ["title"] }),
                    retitle: method.update("write", { fields: ["title"] }),
                }),
            ),
        ),
    ).toThrow(
        new TypeError("object 'memo' methods 'update' and 'retitle' both handle 'PATCH /{id}'"),
    );
});

test("manage types with create verbs", () => {
    // read roles over access's role table without verbs
    const readRole = defineObject({
        name: "role",
        plural: "roles",
        title: t`${plural(argument("count"), { one: "Role", other: "Roles" })}`,
        mapping: ObjectPolicy.readMapping(accessRole),
    });

    expect([card.isDeclarable(), note.isDeclarable(), readRole.isDeclarable()]).toEqual([
        true,
        true,
        false,
    ]);
});

test("relate installation references", () => {
    // place emissions in a space type standing for the space principal, a scope installations live in
    const placed = defineObject({
        name: "space",
        plural: "spaces",
        title: t`${plural(argument("count"), { one: "Space", other: "Spaces" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            represents: principal.space,
            permissions: {},
        },
    });
    const emission = defineObject({
        name: "emission",
        plural: "emissions",
        title: t`${plural(argument("count"), { one: "Emission", other: "Emissions" })}`,
        scope: placed,
        fields: { installation: field.reference(installation).optional() },
        access: {
            permissions: { read: through("installation", "observe") },
        },
    });

    expect(ObjectPolicy.mapping(emission).relations["installation"]).toEqual({
        column: "installationId",
    });
});

test("grant all but reserved permissions", () => {
    const vaulted = defineObject({
        name: "vaulted",
        plural: "vaulteds",
        title: t`${plural(argument("count"), { one: "Vaulted", other: "Vaulteds" })}`,
        scope: "universe",
        fields: {},
        access: {
            permissions: { read: none(), write: none(), consume: none() },
            reserved: ["consume"],
        },
    });

    expect([vaulted.permissions, vaulted.grantable]).toEqual([
        ["read", "write", "consume", "manage"],
        ["read", "write", "manage"],
    ]);
});

/** Walls a controller tears down, which stacks declare after the notes they show. */
const wall = defineObject(
    {
        name: "wall",
        plural: "walls",
        title: t`${plural(argument("count"), { one: "Wall", other: "Walls" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: ["write", "control"],
        },
        traits: [controlled()],
    },
    (method) => ({
        create: method.create("write"),
        update: method.update("write", { fields: ["title"] }),
        delete: method.delete("write"),
    }),
);

test("retire a controlled object first", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // declare a note and a wall after it
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { wall }, tables: [] }],
                follows: [],
                tables: [space.table, note.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(space.table).values({
                id: spaceId,
                scope: Scope.universe.id,
                createdAt: 0,
                updatedAt: 0,
            }),
    );
    const store = await TestObjectStore.receive(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([note, wall]),
        policies: [space],
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: note.package },
    });
    const objects = [note, wall.implement({ declaration: { after: [note] } })];
    let applied: JsonObject = {};
    const apply = async (document: JsonObject) => {
        const plan = await new Stack({
            database,
            isHome: false,
            objects,
            manager: manager,
            as: spacePrincipal(spaceId),
            declarer: () => Caller.of(spacePrincipal(spaceId)),
            scope: spaceId,
            document,
            applied,
            store,
        }).apply(world.clock.now());
        applied = document;

        return plan;
    };
    await apply({ notes: { one: { title: "first" } }, walls: { main: { title: "Main" } } });

    // drop both: delete the wall, and plan the note's deletion until the wall's controller finishes
    const dropped = await apply({});
    const notes = await database.select({ name: note.table.managerName }).from(note.table);

    // finish the wall's deletion as its controller does, then drop again, deleting the note
    const [row] = await database.select().from(wall.table);
    const torn: ObjectType = wall;
    await store.mutate(store.as(wall), {
        id: RequestId.create(world),
        calls: [torn.call("finalize", wall.target(present(row, "the wall")))],
    });
    const finished = await apply({});
    expect([dropped, notes, finished]).toEqual([
        {
            steps: [
                { action: "delete", target: "wall/main", risk: "destructive", detail: "retire" },
                { action: "delete", target: "note/one", risk: "destructive", detail: "retire" },
            ],
            deferred: "walls main finish deleting first",
        },
        [{ name: "one" }],
        {
            steps: [
                { action: "delete", target: "note/one", risk: "destructive", detail: "retire" },
            ],
        },
    ]);
});
