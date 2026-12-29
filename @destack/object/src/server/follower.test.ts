import { SYSTEM_TABLES } from "../stack/db.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import { testSimulation, testEvents, serversOf, followReplicas } from "../test/index.ts";
import { testCallKey } from "../test/context.ts";
import { expect, onTestFinished, test } from "@destack/test";
import {
    AccessContext,
    Caller,
    Grant,
    type GrantPermission,
    none,
    principal,
    relation,
    through,
    union,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Relationship,
    permission,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { eq, type Change, type LogPosition, Table, TABLE, asc, defineDatabase } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Failure } from "@destack/error";
import { schema, nth, type Identifier, Uuid, type UuidEnvironment } from "@destack/schema";
import { type Page, replicaPosition, Scope, type Subject, ReplicaSet } from "@destack/sync";
import { defineObject, field, tablesOf, nested, propagated, call, relationship } from "../index.ts";
import { Follower } from "./follower.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import type { Environment } from "@destack/environment";
import type { DatabaseConnection } from "@destack/db/database";
import { ObjectStore } from "./index.ts";
import { TestObjectStore, testBuiltin } from "../test/index.ts";
import { defineServer } from "./implementation.ts";
import * as spaceFixture from "../test/space.ts";
import * as noteFixture from "../test/note.ts";
import * as deviceFixture from "../../tests/fixture/device.ts";
import { users } from "../../tests/fixture/user.ts";
import { TestRemote } from "../test/publisher.ts";
import type { ObjectRemote } from "../replica/remote.ts";

/** The spaces the notebooks live in. */
const space = defineObject({
    name: "space",
    plural: "spaces",
    title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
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
    title: t`${plural(argument("count"), { one: "notebook", other: "notebooks" })}`,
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
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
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

test("redecide on access changes", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });
    const audience = await Follower.of(
        store,
        spaceId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const decided = async (write: () => PromiseLike<unknown>, tables: readonly Table[]) => {
        const { sequence } = await database.log.position();
        await write();
        const { changes } = await database.log.read({ tables, after: sequence });

        return Promise.all(changes.map(async (change) => await outcome(audience, change)));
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
    const teamType = {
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
                                    object: teamType,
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

    // invalidate no rows on a new scope
    const { changes: created } = await database.log.read({ tables: [Scope.table], after: 0 });
    const { rows: invalidated } = await audience.invalidates([nth(created, 0)]);
    expect([nth(created, 0).operation, invalidated]).toEqual(["insert", undefined]);

    // invalidate the space and its rows on suspend
    const { sequence } = await database.log.position();
    await new TestAccess(database, world).suspendReplica(spaceId, 2);
    const position = await database.log.position();
    const { changes } = await database.log.read({ tables: [Scope.table], after: sequence });
    const { rows: suspended } = await audience.invalidates([nth(changes, 0)]);
    const conditions =
        suspended === undefined
            ? new Map<Table, unknown>()
            : await suspended([database.log.at(position)]);
    const within = { scope: { in: [spaceId] } };
    expect([...conditions].map(([table, where]) => [table[TABLE].sqlName, where])).toEqual([
        ["destack__object__space", { OR: [{ id: { in: [spaceId] } }, within] }],
        ["destack__object__notebook", { OR: [within] }],
        ["destack__object__note", { OR: [within] }],
    ]);
});

test("tell the access with a role from the access without", async () => {
    // let ada read the notebooks of a space by a role there
    const world = testSimulation().environment("test");
    const { tables } = tablesOf({
        packages: [objectPackage, { objects: { space, notebook, note }, tables: [] }],
        follows: [],
        tables: [],
    });
    const storage = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const place = space.reference(Scope.universe.id, spaceId);
    const access = new TestAccess(database, world);
    await access.replicateScope(place, space.policy);
    const permissions = [notebook.permission("read")];
    const role = await access.replicateRole(
        place,
        { name: "reader", description: "", permissions },
        ada,
        1,
    );
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });

    // name her access, at a position when given
    const named = async (position?: LogPosition) => {
        const context = AccessContext.of(Caller.of(ada), world.clock.now());
        const audience = await Follower.of(store, spaceId, context);
        await audience.refresh(position);

        return [audience.key, await audience.digest()];
    };
    const [before, again] = [await named(), await named()];

    // take the role, then name her access now and at the position before that
    const position = await database.log.position();
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.roleId, schema.identifier("role").parse(role))),
    );
    const [after, earlier] = [await named(), await named(position)];
    expect({
        again: before.map((name, index) => name === again[index]),
        after: before.map((name, index) => name === after[index]),
        earlier: before.map((name, index) => name === earlier[index]),
    }).toEqual({ again: [true, true], after: [false, false], earlier: [true, true] });
});

test("tell the access under a wide grant from the access under a narrow one", async () => {
    // let an app act for ada in a space
    const world = testSimulation().environment("test");
    const { tables } = tablesOf({
        packages: [objectPackage, { objects: { space, notebook, note }, tables: [] }],
        follows: [],
        tables: [],
    });
    const storage = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const { database } = storage;
    const access = new TestAccess(database, world);
    await access.replicateScope(space.reference(Scope.universe.id, spaceId), space.policy);
    const app = principal.installation.reference(spaceId, "notes");
    const read = { permission: notebook.permission("read"), scope: spaceId };
    const granted = await access.replicateGrant(ada, app, [read]);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });

    // name the app's access under what the space approves, which a replica resumes by
    const now = world.clock.now();
    const caller = Grant.caller({ subject: ada, actors: [app] }, [granted], now);
    const named = async (approved: readonly GrantPermission[]) => {
        await access.approve(app, approved);
        const audience = await Follower.of(store, spaceId, AccessContext.of(caller, now));

        return [audience.key, await audience.digest()];
    };
    const [wide, again, narrow] = [await named([read]), await named([read]), await named([])];
    expect({
        again: wide.map((name, index) => name === again[index]),
        narrow: wide.map((name, index) => name === narrow[index]),
    }).toEqual({ again: [true, true], narrow: [false, false] });
});

/** Shelves of a space, read by their viewers. */
const shelf = defineObject({
    name: "shelf",
    plural: "shelves",
    title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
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
    title: t`${plural(argument("count"), { one: "album", other: "albums" })}`,
    scope: space,
    fields: {},
    access: {
        relations: { shelf: { subjects: [shelf] }, owner: { subjects: [principal.user] } },
        permissions: { read: union(relation("owner"), through("shelf", "read")) },
    },
});

test("list a type the store serves after the follow starts", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the notebooks alone
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space, notebook, note }, tables: [] }],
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });

    // follow as ada, then serve the notes
    const audience = await Follower.of(
        store,
        spaceId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const unserved = (() => {
        try {
            return audience.refusal(note.table);
        } catch (error) {
            return error instanceof Error ? error.message : error;
        }
    })();
    store.apply(serversOf([space, notebook, note]), []);

    // expect a refusal, then the notes
    expect([unserved, audience.refusal(note.table)]).toEqual([
        "feed is unavailable: object type of table 'note' not found",
        undefined,
    ]);
});

test("refuse the rows of a type served anew", async () => {
    // serve the folders
    const world = testSimulation().environment("test");
    const define = () =>
        defineObject({
            name: "folder",
            plural: "folders",
            title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
            scope: space,
            fields: { name: field.string() },
            access: { permissions: { read: through("scope", "read"), write: none() } },
        });
    const folder = define();
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { space, folder }, tables: [] }],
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, folder]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: folder.package },
    });

    // read as ada, by her access and by containment, then serve the folders anew
    const reader = AccessContext.of(Caller.of(ada), world.clock.now());
    const followers = [
        await Follower.of(store, spaceId, reader),
        await Follower.of(store, spaceId, reader, { isContained: true }),
    ];
    const position = await database.log.position();
    const conceal = async (table: Table) =>
        await Promise.all(
            followers.map(
                async (follower) =>
                    await follower
                        .conceals(table, [], position)
                        .catch((error: unknown) => Failure.of(error)),
            ),
        );
    const before = await conceal(folder.table);
    const anew = define();
    store.apply(serversOf([space, anew]), []);
    const refused = await conceal(folder.table);

    // expect both to refuse the replaced table with a failure a follow resumes after
    expect({
        before,
        refused: refused.map((each) =>
            "message" in each
                ? { message: each.message, isTransient: Failure.isTransient(each) }
                : each,
        ),
        after: await conceal(anew.table),
        untyped: await conceal(replicaPosition),
    }).toEqual({
        before: [[], []],
        refused: [1, 2].map(() => ({
            message: "feed is unavailable: object type of table 'folder' not found",
            isTransient: true,
        })),
        after: [[], []],
        untyped: [[], []],
    });
});

test("redecide on followed relationships", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, shelf, album]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: album.package },
    });
    const audience = await Follower.of(
        store,
        spaceId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const relate = async (
        name: string,
        subject: Subject,
        object: Subject = album.reference(spaceId, albumId),
    ) => {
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
                                object,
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

        return {
            outcomes: await Promise.all(
                changes.map(async (change) => await outcome(audience, change)),
            ),
            reached: await Promise.all(
                changes.map(async (change) => {
                    const { rows: read } = await audience.invalidates([change]);
                    const reached = await read?.([database.log.at(await database.log.position())]);

                    return reached?.get(album.table) ?? null;
                }),
            ),
        };
    };

    // decide the album's rows again once it goes on the shelf, and leave bob's ownership alone
    const shelved = await relate("shelf", shelf.reference(spaceId, shelfId));
    const owner = await relate("owner", principal.user.reference(Scope.universe.id, "bob"));

    // reach the album through a set's grant, and through a member joining the set it grants
    const viewers = { ...shelf.reference(spaceId, shelfId), relation: "member" };
    const granted = await relate("viewer", viewers);
    const joined = await relate("member", ada, shelf.reference(spaceId, shelfId));

    // read a person's scope row by the scope column of its type's mapping
    const bob = principal.user.reference(Scope.universe.id, "bob");
    const { sequence } = await database.log.position();
    await relate("follower", ada, bob);
    const { changes } = await database.log.read({ tables: [accessRelationship], after: sequence });
    const { rows: read } = await audience.invalidates(changes);
    const reached = await read?.([database.log.at(await database.log.position())]);
    expect({
        shelved: shelved.outcomes,
        owner: owner.outcomes,
        granted: granted.outcomes,
        joined: joined.outcomes,
        reached: [granted.reached, joined.reached],
        followed: reached?.get(Scope.table),
    }).toEqual({
        shelved: ["rows"],
        owner: ["none"],
        granted: ["rows"],
        joined: ["rows"],
        reached: [[{ OR: [{ id: { in: [albumId] } }] }], [{ OR: [{ id: { in: [albumId] } }] }]],
        followed: { OR: [{ scope: { in: ["bob"] } }] },
    });
});

/** Build a fresh identifier of a type in a world. */
function newId<Prefix extends string>(prefix: Prefix, world: UuidEnvironment): Identifier<Prefix> {
    return schema.identifier(prefix).parse(`${prefix}-${Uuid.v7(world)}`);
}

test("drop expired shares live", async () => {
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([space, notebook, note]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: notebook.package },
    });
    const [following, identical] = await Promise.all([
        Follower.of(store, spaceId, AccessContext.of(Caller.of(ada), world.clock.now())),
        Follower.of(store, spaceId, AccessContext.of(Caller.of(ada), world.clock.now())),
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

test("propagate account keys", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // propagate three keys of an account to its space: ada reads two, uses one, and has no relation to carol's
    const account = defineObject({
        name: "account",
        plural: "accounts",
        title: t`${plural(argument("count"), { one: "account", other: "accounts" })}`,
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
        title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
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
        title: t`${plural(argument("count"), { one: "key", other: "keys" })}`,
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
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, roomId),
        servers: serversOf([account, room, key]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: key.package },
    });
    const audience = await Follower.of(
        store,
        roomId,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    const rows = await database.select().from(key.table).orderBy(key.table.name);
    const position = await database.log.position();
    const names = (allowed: ReadonlySet<number>) =>
        rows.filter((_row, index) => allowed.has(index)).map((row) => row.name);
    const selected = async () =>
        (
            await database
                .select()
                .from(key.table)
                .where(await audience.readable(key.table))
                .orderBy(key.table.name)
        ).map((row) => row.name);

    // pass the two keys ada reads for listing exactly and in memory, never carol's, and only ada's under her use
    expect({
        listed: names(await audience.visible(key.table, rows, position)),
        used: names(await audience.visible(key.table, rows, position, "use")),
        selected: await selected(),
    }).toEqual({
        listed: ["Ada's", "Bob's"],
        used: ["Ada's"],
        selected: ["Ada's", "Bob's"],
    });

    // list the same keys from the universe, the scope above their account
    const above = await Follower.of(
        store,
        Scope.universe.id,
        AccessContext.of(Caller.of(ada), world.clock.now()),
    );
    expect(names(await above.visible(key.table, rows, position))).toEqual(["Ada's", "Bob's"]);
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

/** People of the universe the spaces they joined read. */
const person = defineObject({
    name: "person",
    plural: "people",
    title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
    scope: "universe",
    fields: { name: field.string() },
    container: "scope",
    access: {
        relations: { joined: { subjects: [principal.space], grantedBy: null } },
        permissions: { read: relation("joined") },
    },
});

/** Profiles living in their person's scope, read by whoever reads the person. */
const profile = defineObject({
    name: "profile",
    plural: "profiles",
    title: t`${plural(argument("count"), { one: "profile", other: "profiles" })}`,
    scope: person,
    fields: {
        handle: field.string(),
        email: field.string().guard({ read: "manage" }),
    },
    access: {
        permissions: { read: through("person", "read"), manage: none() },
    },
});

/** Teams of the universe, with no replicas in the space. */
const team = defineObject({
    name: "team",
    plural: "teams",
    title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
    scope: "universe",
    fields: { name: field.string() },
    container: "scope",
    access: {
        permissions: { read: none() },
    },
});

/** Badges living in a person's or a team's scope, each listed to the spaces it is shown to. */
const badge = defineObject({
    name: "badge",
    plural: "badges",
    title: t`${plural(argument("count"), { one: "badge", other: "badges" })}`,
    scope: [person, team],
    fields: { label: field.string() },
    access: {
        relations: { shown: { subjects: [principal.space], grantedBy: null } },
        permissions: { read: relation("shown") },
    },
});

/** Cards of the universe, listed to the spaces shown them and read whole by those given them. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: "universe",
        fields: { title: field.string(), body: field.string() },
        access: {
            relations: {
                shown: { subjects: [principal.space], grantedBy: null },
                given: { subjects: [principal.space], grantedBy: null },
            },
            permissions: {
                list: union(relation("shown"), relation("given")),
                view: relation("given"),
                read: permission("view"),
            },
            guard: { read: "view", except: ["title"] },
        },
    },
    (method) => ({ list: method.list() }),
);

/** The people and their profiles a space reads. */
const PEOPLE = {
    scope: Scope.universe.id,
    queries: [person.query({}), profile.query({ scope: EVERY_SCOPE })],
};

/** The people and the badges a space is shown. */
const SHOWN = {
    scope: Scope.universe.id,
    queries: [person.query({}), badge.query({ scope: EVERY_SCOPE })],
};

/** The cards a space lists. */
const CARDS = { scope: Scope.universe.id, queries: [card.query({})] };

/** The people a space reads. */
const MEMBERS = { scope: Scope.universe.id, queries: [person.query({})] };

/** Serve people and profiles over a database, following them at the universe through a remote. */
async function serve(world: Environment, database: DatabaseConnection, remote?: ObjectRemote) {
    return new ObjectStore({
        chain: async () =>
            remote === undefined ? undefined : { kind: "follower", parent: Scope.universe.id },
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf(
            [person, profile],
            remote === undefined ? {} : { follows: [person, profile], shapes: [PEOPLE] },
        ),
        ...(remote === undefined ? {} : { remote }),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: person.package,
        },
    });
}

test("replicate people's profiles", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const tables = [...SYSTEM_TABLES, ...person.tables, ...profile.tables, ...call.tables];
    const home = await TestDatabase.create(tables, { environment: world, isMigrated: true });
    const declared = defineDatabase({
        name: "space",
        ...tablesOf({ packages: [objectPackage], follows: [person, profile], tables: [] }),
    });
    const spaceStorage = await TestDatabase.create(declared, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(async () => {
        await Promise.all([home.close(), spaceStorage.close()]);
    });

    // create three people at home with a profile each, one of them suspended
    const now = 1;
    const adaId = personId(1);
    const bob = personId(2);
    const cy = personId(3);
    const people = [adaId, bob, cy];
    for (const id of people) {
        await new TestAccess(home.database, world).replicateScope(
            person.reference(Scope.universe.id, id),
            person.policy,
        );
    }
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                people
                    .map((id) => ({
                        id,
                        name: id,
                        scope: "universe",
                        createdAt: now,
                        updatedAt: now,
                    }))
                    .map((each) =>
                        Table.completeRow(person.table, Table.values(person.table, each)),
                    ),
            ),
    );
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(profile.table).values(
                people
                    .map((id, index) => ({
                        id: profileId(id),
                        handle: `@${index}`,
                        email: `${index}@example.com`,
                        scope: id,
                        createdAt: now,
                        updatedAt: now,
                    }))
                    .map((each) =>
                        Table.completeRow(profile.table, Table.values(profile.table, each)),
                    ),
            ),
    );
    await new TestAccess(home.database, world).suspendReplica(cy, now);

    // let the space read ada and the suspended cy
    const served = await serve(world, home.database);
    const join = (id: string) =>
        new TestAccess(home.database, world).replicateRelationship(
            person.reference(Scope.universe.id, id),
            "joined",
            principal.space.reference(Scope.universe.id, spaceId),
        );
    const joined = await join(adaId);
    await join(cy);

    // store the space's replica of the universe in its database, decided at home for the space
    const replicating: ObjectStore = await serve(
        world,
        spaceStorage.database,
        TestRemote.of({
            request: async () => {},
            stream: (asked, signal) =>
                served.source.replicate(
                    asked,
                    asked.after,
                    {
                        subject: principal.space.reference(Scope.universe.id, asked.target),
                    },
                    signal,
                ),
        }),
    );
    await new TestAccess(home.database, world).replicateScope(
        principal.space.reference(Scope.universe.id, spaceId),
        principal.space,
    );
    const { tasks } = await followReplicas(replicating, {
        isFollowed: isUniverseKey,
    });
    onTestFinished(() => tasks.close());
    const replicated = async () => {
        await new ReplicaSet(spaceStorage.database).wait(
            Scope.universe.id,
            await home.database.log.position(),
            world.clock.timeout(5000),
        );

        return {
            people: (
                await spaceStorage.database
                    .select()
                    .from(person.table)
                    .orderBy(asc(person.table.id))
            ).map((row) => row.id),
            profiles: (
                await spaceStorage.database
                    .select()
                    .from(profile.table)
                    .orderBy(asc(profile.table.id))
            ).map((row) => [row.id, row.scope, row.handle, row.email]),
        };
    };

    // replicate the readable people, and the active scope's profile without its guarded field
    expect(await replicated()).toEqual({
        people: [adaId, cy],
        profiles: [[profileId(adaId), adaId, "@0", null]],
    });

    // add a person joining the space with their profile
    await join(bob);
    expect(await replicated()).toEqual({
        people: [adaId, bob, cy],
        profiles: [
            [profileId(adaId), adaId, "@0", null],
            [profileId(bob), bob, "@1", null],
        ],
    });

    // take a person leaving the space out with their profile
    await home.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, joined)),
    );
    expect(await replicated()).toEqual({
        people: [bob, cy],
        profiles: [[profileId(bob), bob, "@1", null]],
    });
});

test("replicate shown badges", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // create ada and a team at home, the team's badges and ada's badges
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { person, team: team, badge }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const spaceStorage = await TestDatabase.create(
        defineDatabase({
            name: "space",
            ...tablesOf({ packages: [objectPackage], follows: [person, badge], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), spaceStorage.close()]);
    });
    const now = 1;
    const adaId = personId(1);
    const crew = schema.identifier("team").parse("team-01996ab0-0000-7000-8000-000000000001");
    await new TestAccess(home.database, world).replicateScope(
        person.reference(Scope.universe.id, adaId),
        person.policy,
    );
    await new TestAccess(home.database, world).replicateScope(
        team.reference(Scope.universe.id, crew),
        team.policy,
    );
    const at = { createdAt: now, updatedAt: now };
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(person.table).values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, {
                        id: adaId,
                        name: "Ada",
                        scope: "universe",
                        ...at,
                    }),
                ),
            ),
    );
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(team.table).values(
                Table.completeRow(
                    team.table,
                    Table.values(team.table, {
                        id: crew,
                        name: "Crew",
                        scope: "universe",
                        ...at,
                    }),
                ),
            ),
    );
    const badges = [
        [badgeId(1), crew, "shown in the team"],
        [badgeId(2), crew, "hidden in the team"],
        [badgeId(3), adaId, "shown in ada's scope"],
    ] as const;
    await home.database.transaction(
        async (transaction) =>
            await transaction
                .insert(badge.table)
                .values(
                    badges
                        .map(([id, scope, label]) => ({ id, scope, label, ...at }))
                        .map((each) =>
                            Table.completeRow(badge.table, Table.values(badge.table, each)),
                        ),
                ),
    );

    // let the space read ada, and show it the first and the last badge
    const served = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([person, team, badge]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: person.package },
    });
    const fixture = new TestAccess(home.database, world);
    const spaceSubject = principal.space.reference(Scope.universe.id, spaceId);
    await fixture.replicateRelationship(
        person.reference(Scope.universe.id, adaId),
        "joined",
        spaceSubject,
    );
    for (const [id, scope] of [badges[0], badges[2]]) {
        await fixture.replicateRelationship(badge.reference(scope, id), "shown", spaceSubject);
    }

    // replicate the universe the space reads into its database, which serves only people and badges
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: principal.space.reference(Scope.universe.id, spaceId),
        servers: serversOf([person, badge], { follows: [person, badge], shapes: [SHOWN] }),
        remote: TestRemote.of({
            request: async () => {},
            stream: (asked, signal) =>
                served.source.replicate(
                    asked,
                    asked.after,
                    {
                        subject: principal.space.reference(Scope.universe.id, asked.target),
                    },
                    signal,
                ),
        }),
        callKey: testCallKey,
        events: await testEvents(spaceStorage.database, world),
        origin: { package: person.package },
    });
    await follow(replicating, home.database, spaceStorage.database);

    // list the shown badges of the team and of ada, and withhold the hidden one
    const replicated = await spaceStorage.database
        .select()
        .from(badge.table)
        .orderBy(asc(badge.table.id));
    expect(replicated.map((row) => [row.id, row.scope, row.label])).toEqual([
        [badgeId(1), crew, "shown in the team"],
        [badgeId(3), adaId, "shown in ada's scope"],
    ]);
});

test("replicate guarded rows whole", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { card }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const spaceStorage = await TestDatabase.create(
        defineDatabase({
            name: "space",
            ...tablesOf({ packages: [objectPackage], follows: [card], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), spaceStorage.close()]);
    });

    // create a card the space is shown and a card it is given
    const at = { scope: "universe", createdAt: 1, updatedAt: 1 };
    const [shown, given] = [cardId(1), cardId(2)];
    await home.database.transaction(
        async (transaction) =>
            await transaction.insert(card.table).values(
                [
                    { id: shown, title: "Shown", body: "the shown card's body", ...at },
                    { id: given, title: "Given", body: "the given card's body", ...at },
                ].map((each) => Table.completeRow(card.table, Table.values(card.table, each))),
            ),
    );
    const spaceSubject = principal.space.reference(Scope.universe.id, spaceId);
    const fixture = new TestAccess(home.database, world);
    await fixture.replicateRelationship(
        card.reference(Scope.universe.id, shown),
        "shown",
        spaceSubject,
    );
    await fixture.replicateRelationship(
        card.reference(Scope.universe.id, given),
        "given",
        spaceSubject,
    );

    // serve the cards at home and replicate what the space lists
    const served = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spaceSubject,
        servers: serversOf([card]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: card.package },
    });
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spaceSubject,
        servers: serversOf([card], { follows: [card], shapes: [CARDS] }),
        remote: TestRemote.of({
            request: async () => {},
            stream: (asked, signal) =>
                served.source.replicate(
                    asked,
                    asked.after,
                    { subject: principal.space.reference(Scope.universe.id, asked.target) },
                    signal,
                ),
        }),
        callKey: testCallKey,
        events: await testEvents(spaceStorage.database, world),
        origin: { package: card.package },
    });
    await follow(replicating, home.database, spaceStorage.database);

    // replicate the given card whole, and withhold the shown card a replica could store only concealed
    const replicated = await spaceStorage.database
        .select()
        .from(card.table)
        .orderBy(asc(card.table.id));
    expect(replicated.map((row) => [row.id, row.title, row.body])).toEqual([
        [given, "Given", "the given card's body"],
    ]);
});

test("replicate each person once", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const home = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { person }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    const spaceStorage = await TestDatabase.create(
        defineDatabase({
            name: "space",
            ...tablesOf({ packages: [objectPackage], follows: [person], tables: [] }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(async () => {
        await Promise.all([home.close(), spaceStorage.close()]);
    });

    // create ada, who joined the space, and bob, who did not yet
    const at = { scope: "universe", createdAt: 1, updatedAt: 1 };
    const spaceSubject = principal.space.reference(Scope.universe.id, spaceId);
    const [adaId, bob, cy] = [personId(1), personId(2), personId(3)];
    const join = (database: DatabaseConnection, id: string) =>
        new TestAccess(database, world).replicateRelationship(
            person.reference(Scope.universe.id, id),
            "joined",
            spaceSubject,
        );
    for (const id of [adaId, bob]) {
        await new TestAccess(home.database, world).replicateScope(
            person.reference(Scope.universe.id, id),
            person.policy,
        );
        await home.database.transaction(
            async (transaction) =>
                await transaction
                    .insert(person.table)
                    .values(
                        Table.completeRow(
                            person.table,
                            Table.values(person.table, { id, name: id, ...at }),
                        ),
                    ),
        );
    }
    const joined = await join(home.database, adaId);

    // serve the people and their relationships as objects, and replica what the space reads
    const served = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: spaceSubject,
        servers: serversOf([person, relationship]),
        callKey: testCallKey,
        events: await testEvents(home.database, world),
        origin: { package: person.package },
    });
    const replicating: ObjectStore = new ObjectStore({
        chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
        environment: world,
        principal: spaceSubject,
        servers: serversOf([person], { follows: [person], shapes: [MEMBERS] }),
        remote: TestRemote.of({
            request: async () => {},
            stream: (asked, signal) =>
                served.source.replicate(
                    asked,
                    asked.after,
                    {
                        subject: principal.space.reference(Scope.universe.id, asked.target),
                    },
                    signal,
                ),
        }),
        callKey: testCallKey,
        events: await testEvents(spaceStorage.database, world),
        origin: { package: person.package },
    });
    await follow(replicating, home.database, spaceStorage.database);
    const replicated = async () => {
        await new ReplicaSet(spaceStorage.database).wait(
            Scope.universe.id,
            await home.database.log.position(),
            world.clock.timeout(5000),
        );
        const rows = await spaceStorage.database
            .select()
            .from(person.table)
            .orderBy(asc(person.table.id));

        return rows.map((row) => row.id);
    };
    expect(await replicated()).toEqual([adaId]);

    // let bob join the space, then create cy joining it in one commit
    await join(home.database, bob);
    await home.database.transaction(async (transaction) => {
        await new TestAccess(transaction, world).replicateScope(
            person.reference(Scope.universe.id, cy),
            person.policy,
        );
        await transaction
            .insert(person.table)
            .values(
                Table.completeRow(
                    person.table,
                    Table.values(person.table, { id: cy, name: cy, ...at }),
                ),
            );
        await join(transaction, cy);
    });
    expect(await replicated()).toEqual([adaId, bob, cy]);

    // take ada out once she leaves the space
    await home.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, joined)),
    );
    expect(await replicated()).toEqual([bob, cy]);
});

test("allow an owner's rows without a decision", async () => {
    // open a notes space where alice is an owner and bob has no scope-wide access
    const alice = principal.user.reference(Scope.universe.id, users.alice);
    const bob = principal.user.reference(Scope.universe.id, users.bob);
    const served = await TestObjectStore.open({
        packages: [await testBuiltin(defineServer(noteFixture.notesPackage, {}))],
        scope: spaceFixture.space.reference(Scope.universe.id, deviceFixture.spaceId),
        owners: [alice],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());
    const ownerFollower = await Follower.of(
        served.store,
        deviceFixture.spaceId,
        AccessContext.of(Caller.of(alice), served.environment.clock.now()),
    );
    const bobFollower = await Follower.of(
        served.store,
        deviceFixture.spaceId,
        AccessContext.of(Caller.of(bob), served.environment.clock.now()),
    );

    // write a notebook, and read the rows that each caller has for sure
    const client = served.as(users.alice).client(noteFixture.notesPackage);
    const { id } = await client.notebook.create({ spaceId: deviceFixture.spaceId, name: "Plans" });
    const { table } = noteFixture.notebook;
    const rows = async (follower: Follower) => {
        const reach = await follower.candidates(table, "all");

        return await served.database
            .select({ id: table.id })
            .from(table)
            .where(reach === "all" ? undefined : reach);
    };
    expect({ owner: await rows(ownerFollower), bob: await rows(bobFollower) }).toEqual({
        owner: [{ id }],
        bob: [],
    });

    // leave no row of the space to a decision for the owner alone
    const scopes = [deviceFixture.spaceId];
    expect(await ownerFollower.candidates(table, "all", undefined, scopes)).toBe("all");
    expect(await bobFollower.candidates(table, "all", undefined, scopes)).not.toBe("all");
});

/** Follow a server's replicas until they are at the home database's position, until test end. */
async function follow(
    replicating: ObjectStore,
    home: DatabaseConnection,
    spaceStorage: DatabaseConnection,
): Promise<void> {
    // record the space at home, as the universe stores its row
    await new TestAccess(home, replicating.environment).replicateScope(
        principal.space.reference(Scope.universe.id, spaceId),
        principal.space,
    );

    // run the replica controller's key of the universe's rows
    const { tasks } = await followReplicas(replicating, {
        isFollowed: isUniverseKey,
    });
    onTestFinished(() => tasks.close());

    // wait for the replica to arrive at home
    await new ReplicaSet(spaceStorage).wait(
        Scope.universe.id,
        await home.log.position(),
        replicating.environment.clock.timeout(5000),
    );
}

/** Report whether a replica key follows a shape at the universe. */
function isUniverseKey(key: string): boolean {
    return key.endsWith(` ${Scope.universe.id}`);
}

/** Build the identifier of a numbered card. */
function cardId(index: number): Identifier<"card"> {
    return schema.identifier("card").parse(`card-01996ab0-0000-7000-8000-00000000000${index}`);
}

/** Build the identifier of a numbered badge. */
function badgeId(index: number): Identifier<"badge"> {
    return schema.identifier("badge").parse(`badge-01996ab0-0000-7000-8000-00000000000${index}`);
}

/** Build the identifier of a numbered person. */
function personId(index: number): Identifier<"person"> {
    return schema.identifier("person").parse(`person-01996ab0-0000-7000-8000-00000000000${index}`);
}

/** Build the identifier of a person's profile. */
function profileId(id: string): Identifier<"profile"> {
    return schema.identifier("profile").parse(id.replace("person", "profile"));
}

/** Name what a change does to a follower's rows: all redecided, some reached, or none. */
async function outcome(follower: Follower, change: Change): Promise<"all" | "rows" | "none"> {
    // redecide every row, else reach some rows, else none
    const { all, rows } = await follower.invalidates([change]);
    if (all.length > 0) {
        return "all";
    } else if (rows !== undefined) {
        return "rows";
    } else {
        return "none";
    }
}
