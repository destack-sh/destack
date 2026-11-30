import { testSimulation, testEvents, serversOf, TestObjectStore } from "../test/index.ts";
import { testCallKey } from "../test/context.ts";
import { expect, onTestFinished, test } from "@destack/test";
import {
    AccessContext,
    Caller,
    none,
    principal,
    relation,
    through,
    union,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Relationship,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { eq, Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { schema, type Identifier, Uuid, type UuidEnvironment } from "@destack/schema";
import { type Page, Scope, type Subject } from "@destack/sync";
import { defineObject, field, tablesOf, nested, propagated } from "../index.ts";
import { AccessAudience } from "./audience.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";

/** The spaces the notebooks live in. */
const space = defineObject({
    name: "space",
    plural: "spaces",
    title: t`${plural(argument("count"), { one: "Space", other: "Spaces" })}`,
    scope: "universe",
    fields: {},
    container: "partition",
    access: {
        permissions: { read: none() },
    },
});

/** Notebooks of a space, read by their viewers and by people with a role granting it. */
const notebook = defineObject({
    name: "notebook",
    plural: "notebooks",
    title: t`${plural(argument("count"), { one: "Notebook", other: "Notebooks" })}`,
    scope: space,
    fields: { name: field.string() },
    access: {
        relations: { viewer: { subjects: [principal.user] } },
        permissions: { read: relation("viewer") },
    },
});

/** Notes in notebooks, read by whoever reads their notebook. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
    scope: space,
    fields: { title: field.string() },
    access: {
        permissions: { read: through("parent", "read") },
    },
    traits: [nested({ in: notebook, delete: "cascade", add: "read" })],
});

/** How long the shared notebook stays shared, in milliseconds. */
const SHARED_MILLISECONDS = 200;

/** The space the notebooks live in. */
const spaceId = schema.identifier("space").parse(`space-01996ab0-0000-7000-8000-00000000a001`);

/** The caller following the space. */
const ada = principal.user.reference(Scope.universe.id, "ada");

test("decide again after changes of the caller's access, and leave other identities' and other roles' changes alone", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create two notebooks with a note each, a role ada has on the first and a role she lacks
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space, notebook, note }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await new TestAccess(database, world).replicateScope(
        space.reference(Scope.universe.id, spaceId),
        space.policy,
    );
    const at = { scope: spaceId, createdAt: 1, updatedAt: 1 };
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(space.table)
                .values({ ...at, id: spaceId, scope: Scope.universe.id }),
    );
    const [first, second] = [newId("notebook", world), newId("notebook", world)];
    await database.transaction(
        async (transaction) =>
            await transaction.insert(notebook.table).values(
                [
                    { ...at, id: first, name: "First" },
                    { ...at, id: second, name: "Second" },
                ].map((each) =>
                    Table.completeRow(notebook.table, Table.values(notebook.table, each)),
                ),
            ),
    );
    const [firstNote, secondNote] = [newId("note", world), newId("note", world)];
    await database.transaction(
        async (transaction) =>
            await transaction.insert(note.table).values(
                [
                    { ...at, id: firstNote, parent: { id: first }, title: "First" },
                    { ...at, id: secondNote, parent: { id: second }, title: "Second" },
                ].map((each) => Table.completeRow(note.table, Table.values(note.table, each))),
            ),
    );
    const [readerRole, otherRole] = [newId("role", world), newId("role", world)];
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRole).values(
                [readerRole, otherRole]
                    .map((id) => ({
                        ...at,
                        id,
                        name: id,
                        description: "Reads notebooks",
                    }))
                    .map((each) => Table.completeRow(accessRole, Table.values(accessRole, each))),
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: newId("relationship", world),
                            object: notebook.reference(spaceId, first),
                            role: readerRole,
                            subject: ada,
                            createdAt: 1,
                            expiresAt: null,
                        }),
                    ),
                ),
            ),
    );

    // follow the space as ada
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });
    const audience = await AccessAudience.of(
        store,
        spaceId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const decided = async (write: () => PromiseLike<unknown>, tables: readonly Table[]) => {
        const { sequence } = await database.log.position();
        await write();
        const { changes } = await database.log.read({ tables, after: sequence });

        return Promise.all(changes.map(async (change) => (await audience.affects(change)).kind));
    };

    // decide again once her role grants reading
    const granted = await decided(
        () =>
            database.transaction(
                async (transaction) =>
                    await transaction.insert(accessRolePermission).values({
                        id: newId("role-permission", world),
                        roleId: readerRole,
                        scope: spaceId,
                        packageId: notebook.policy.definition.packageId,
                        type: notebook.name,
                        name: "read",
                    }),
            ),
        [accessRolePermission],
    );
    expect(granted).toEqual(["all"]);

    // leave a role ada has no binding of, and decide again once her role changes
    const unrelated = await decided(
        () =>
            database.transaction(
                async (transaction) =>
                    await transaction
                        .update(accessRole)
                        .set({ description: "Reads every notebook" })
                        .where(eq(accessRole.id, otherRole)),
            ),
        [accessRole],
    );
    const described = await decided(
        () =>
            database.transaction(
                async (transaction) =>
                    await transaction
                        .update(accessRole)
                        .set({ description: "Reads the first notebook" })
                        .where(eq(accessRole.id, readerRole)),
            ),
        [accessRole],
    );
    expect([unrelated, described]).toEqual([["none"], ["all"]]);

    // decide again once ada joins a team, which her access may read
    const team = {
        packageId: notebook.policy.definition.packageId,
        type: "team",
        scope: Scope.universe.id,
        id: "team-1",
    };
    const joined = await decided(
        () =>
            database.transaction(
                async (transaction) =>
                    await transaction.insert(accessRelationship).values(
                        Table.completeRow(
                            accessRelationship,
                            Table.values(
                                accessRelationship,
                                Relationship.encode({
                                    id: newId("relationship", world),
                                    object: team,
                                    relation: "member",
                                    subject: ada,
                                    createdAt: 1,
                                    expiresAt: null,
                                }),
                            ),
                        ),
                    ),
            ),
        [accessRelationship],
    );
    expect(joined).toEqual(["all"]);

    // decide again once the space is suspended
    const suspended = await decided(
        () => new TestAccess(database, world).suspendReplica(spaceId, 2),
        [Scope.table],
    );
    expect(suspended).toEqual(["all"]);
});

/** Shelves of a space, read by their viewers. */
const shelf = defineObject({
    name: "shelf",
    plural: "shelves",
    title: t`${plural(argument("count"), { one: "Shelf", other: "Shelves" })}`,
    scope: space,
    fields: {},
    access: {
        relations: { viewer: { subjects: [principal.user] } },
        permissions: { read: relation("viewer") },
    },
});

/** Albums read by whoever reads the shelf a relationship puts them on. */
const album = defineObject({
    name: "album",
    plural: "albums",
    title: t`${plural(argument("count"), { one: "Album", other: "Albums" })}`,
    scope: space,
    fields: {},
    access: {
        relations: { shelf: { subjects: [shelf] }, owner: { subjects: [principal.user] } },
        permissions: { read: union(relation("owner"), through("shelf", "read")) },
    },
});

test("decide again once a relationship an arrow follows changes, and leave another identity's relationship alone", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a space with a shelf and an album, following it as ada
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space, shelf, album }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const { database } = storage;
    await new TestAccess(database, world).replicateScope(
        space.reference(Scope.universe.id, spaceId),
        space.policy,
    );
    const at = { scope: spaceId, createdAt: 1, updatedAt: 1 };
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(space.table)
                .values({ ...at, id: spaceId, scope: Scope.universe.id }),
    );
    const [shelfId, albumId] = [newId("shelf", world), newId("album", world)];
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(shelf.table)
                .values(
                    Table.completeRow(
                        shelf.table,
                        Table.values(shelf.table, { ...at, id: shelfId }),
                    ),
                ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(album.table)
                .values(
                    Table.completeRow(
                        album.table,
                        Table.values(album.table, { ...at, id: albumId }),
                    ),
                ),
    );
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, shelf, album]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: album.package },
    });
    const audience = await AccessAudience.of(
        store,
        spaceId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const relate = async (name: string, subject: Subject) => {
        const { sequence } = await database.log.position();
        await database.transaction(
            async (transaction) =>
                await transaction.insert(accessRelationship).values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(
                            accessRelationship,
                            Relationship.encode({
                                id: newId("relationship", world),
                                object: album.reference(spaceId, albumId),
                                relation: name,
                                subject,
                                createdAt: 1,
                                expiresAt: null,
                            }),
                        ),
                    ),
                ),
        );
        const { changes } = await database.log.read({
            tables: [accessRelationship],
            after: sequence,
        });

        return Promise.all(changes.map(async (change) => (await audience.affects(change)).kind));
    };

    // decide the album's rows again once it goes on the shelf, and leave bob's ownership alone
    expect({
        shelved: await relate("shelf", shelf.reference(spaceId, shelfId)),
        owner: await relate("owner", principal.user.reference(Scope.universe.id, "bob")),
    }).toEqual({ shelved: ["rows"], owner: ["none"] });
});

/** Build a fresh identifier of a type in a world. */
function newId<Prefix extends string>(prefix: Prefix, world: UuidEnvironment): Identifier<Prefix> {
    return schema.identifier(prefix).parse(`${prefix}-${Uuid.v7(world)}`);
}

test("drop a notebook from a live replica once the relationship sharing it expires, deciding alike with an identical audience", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { clock } = simulation;
    const world = simulation.environment("test");

    // share a notebook with ada for a moment
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space, notebook, note }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await new TestAccess(database, world).replicateScope(
        space.reference(Scope.universe.id, spaceId),
        space.policy,
    );
    const at = { scope: spaceId, createdAt: 1, updatedAt: 1 };
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(space.table)
                .values({ ...at, id: spaceId, scope: Scope.universe.id }),
    );
    const shared = newId("notebook", world);
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(notebook.table)
                .values(
                    Table.completeRow(
                        notebook.table,
                        Table.values(notebook.table, { ...at, id: shared, name: "Shared" }),
                    ),
                ),
    );
    const expiresAt = clock.now() + SHARED_MILLISECONDS;
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                Table.completeRow(
                    accessRelationship,
                    Table.values(
                        accessRelationship,
                        Relationship.encode({
                            id: newId("relationship", world),
                            object: notebook.reference(spaceId, shared),
                            relation: "viewer",
                            subject: ada,
                            createdAt: 1,
                            expiresAt,
                        }),
                    ),
                ),
            ),
    );

    // follow the notebooks as ada on the test's clock, with a second identical audience deciding alike
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });
    const [following, identical] = await Promise.all([
        AccessAudience.of(store, spaceId, AccessContext.of(Caller.of(ada), world.clock.now())),
        AccessAudience.of(store, spaceId, AccessContext.of(Caller.of(ada), world.clock.now())),
    ]);
    const subscription = new AbortController();
    onTestFinished(() => subscription.abort());
    const pages = store.feed.subscribe(
        { notebooks: { table: notebook.table, scopes: [spaceId] } },
        undefined,
        subscription.signal,
        { audience: following },
    );
    const isShared = following.key === identical.key;

    // send the notebook, then delete it once the clock passes the expiry
    const inserted = await take(pages, (page) =>
        page.changes.some((change) => change.operation === "insert"),
    );
    await simulation.jump(clock.now() + SHARED_MILLISECONDS);
    const deleted = await take(pages, (page) =>
        page.changes.some((change) => change.operation === "delete"),
    );
    expect({
        isShared,
        changes: [...inserted, ...deleted].flatMap((page) =>
            page.changes.map((change) => [change.operation, change.row["id"]]),
        ),
        isExpired: clock.now() >= expiresAt,
    }).toEqual({
        isShared: true,
        changes: [
            ["insert", shared],
            ["delete", shared],
        ],
        isExpired: true,
    });
});

test("decide the keys an account propagates to its space like its own rows, by the type's list and use permissions", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // propagate three keys of an account to its space: ada reads two, uses one, and has no relation to carol's
    const account = defineObject({
        name: "account",
        plural: "accounts",
        title: t`${plural(argument("count"), { one: "Account", other: "Accounts" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            permissions: { read: none() },
        },
    });
    const room = defineObject({
        name: "room",
        plural: "rooms",
        title: t`${plural(argument("count"), { one: "Room", other: "Rooms" })}`,
        scope: account,
        fields: {},
        container: "partition",
        access: {
            permissions: { read: none() },
        },
    });
    const key = defineObject({
        name: "key",
        plural: "keys",
        title: t`${plural(argument("count"), { one: "Key", other: "Keys" })}`,
        scope: [account, room],
        fields: { name: field.string() },
        access: {
            relations: {
                consumer: { subjects: [principal.user] },
                reader: { subjects: [principal.user] },
            },
            permissions: { read: relation("reader"), use: relation("consumer") },
        },
        traits: [propagated({})],
    });
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { account, room, key }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    const accountId = newId("account", world);
    const roomId = newId("room", world);
    const access = new TestAccess(database, world);
    await access.replicateScope(account.reference(Scope.universe.id, accountId), account.policy);
    await access.replicateScope(room.reference(accountId, roomId), room.policy);
    const bob = principal.user.reference(Scope.universe.id, "bob");
    const carol = principal.user.reference(Scope.universe.id, "carol");
    const keys = [
        { id: newId("key", world), name: "Ada's", consumer: ada, isRead: true },
        { id: newId("key", world), name: "Bob's", consumer: bob, isRead: true },
        { id: newId("key", world), name: "Carol's", consumer: carol, isRead: false },
    ];
    const relate = (id: string, name: string, subject: typeof ada) =>
        Relationship.encode({
            id: newId("relationship", world),
            object: key.reference(accountId, id),
            relation: name,
            subject,
            createdAt: 1,
            expiresAt: null,
        });
    for (const { id, name, consumer, isRead } of keys) {
        await database.transaction(async (transaction) => {
            await transaction.insert(key.table).values(
                Table.completeRow(
                    key.table,
                    Table.values(key.table, {
                        id,
                        scope: accountId,
                        name,
                        createdAt: 1,
                        updatedAt: 1,
                    }),
                ),
            );
            await transaction
                .insert(accessRelationship)
                .values(
                    [
                        relate(id, "consumer", consumer),
                        ...(isRead ? [relate(id, "reader", ada)] : []),
                    ].map((each) =>
                        Table.completeRow(
                            accessRelationship,
                            Table.values(accessRelationship, each),
                        ),
                    ),
                );
        });
    }

    // decide the propagated keys for ada in the room, by listing and by her use of them
    const store = TestObjectStore.of({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, roomId),
        servers: serversOf([account, room, key]),
        database,
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: key.package },
    });
    const audience = await AccessAudience.of(
        store,
        roomId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const rows = await database.select().from(key.table).orderBy(key.table.name);
    const position = await database.log.position();
    const names = (allowed: ReadonlySet<number>) =>
        rows.filter((_row, index) => allowed.has(index)).map((row) => row.name);
    const selected = async (permission?: string) =>
        (
            await database
                .select()
                .from(key.table)
                .where(await audience.readable(key.table, permission))
                .orderBy(key.table.name)
        ).map((row) => row.name);

    // pass the two keys ada reads for listing exactly and in memory, never carol's, and only ada's under her use
    expect({
        listed: names(await audience.visible(key.table, rows, position)),
        used: names(await audience.visible(key.table, rows, position, "use")),
        selected: await selected(),
        selectedUsed: await selected("use"),
    }).toEqual({
        listed: ["Ada's", "Bob's"],
        used: ["Ada's"],
        selected: ["Ada's", "Bob's"],
        selectedUsed: ["Ada's"],
    });
});

/** Take pages until one satisfies a condition, with the stream open. */
async function take(pages: AsyncGenerator<Page>, isLast: (page: Page) => boolean): Promise<Page[]> {
    // read the pages one by one, leaving the stream open for a later take
    const taken: Page[] = [];
    for (let next = await pages.next(); next.done !== true; next = await pages.next()) {
        taken.push(next.value);
        if (isLast(next.value)) {
            break;
        }
    }

    return taken;
}
