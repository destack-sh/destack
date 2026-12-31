import { RelationGraph } from "../query/query.ts";
import {
    TestObjectStore,
    testSimulation,
    testEvents,
    serversOf,
    auditedActions,
    settleControl,
    testIdentity,
} from "../test/index.ts";
import { eq, defineDatabase, Now, sql } from "@destack/db";
import { ControlLoop } from "@destack/db/database";
import { RequestId, Scope } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { expect, refusal, onTestFinished, test } from "@destack/test";
import { Caller, principal, relation, through, union } from "@destack/access";
import { present, schema } from "@destack/schema";
import {
    defineObject,
    field,
    type CallableName,
    type ObjectType,
    tablesOf,
    controlled,
    nested,
    trashable,
    call,
    CallEvent,
    definePackage,
    shareable,
} from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";
import { ObjectController } from "../object/controller.ts";
import { DeviceReplica } from "../device/index.ts";
import { worldTelemetry } from "../test/world.ts";
import { TaskGroup } from "@destack/environment";

/** The space containing the credentials. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** Credentials that retain their record after a purge, reserved to their custodian. */
const credential = defineObject(
    {
        name: "credential",
        plural: "credentials",
        title: t`${plural(argument("count"), { one: "credential", other: "credentials" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            custodian: field.reference(principal.user),
            value: field.string().optional(),
        },
        access: {
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                purge: union(relation("custodian"), through("scope", "manage")),
            },
        },
        traits: [
            trashable({ within: { minutes: 1 }, by: "write", purge: "purge", retain: "record" }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["custodian", "value"] }),
    }),
);

/** The database with the credentials, their access and the journal. */
const credentialDatabase = defineDatabase({
    name: "main",
    ...tablesOf({
        packages: [objectPackage, { objects: { credential }, tables: [] }],
        follows: [],
        tables: [],
    }),
});

test("purge and restore records", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { clock } = simulation;
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(credentialDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);

    // serve credentials with a purge handler that destroys the value
    const handled = credential.implement({
        methods: {
            purge: async (target, next) => {
                await target.update({ value: null });

                return next();
            },
        },
    });
    const events = await testEvents(database, world);
    const serve = async (object: ObjectType) =>
        ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
            chain: async () => undefined,
            principal: spacePrincipal(spaceId),
            servers: serversOf([object]),
            callKey: testCallKey,
            events,
            origin: {
                package: credential.package,
            },
            environment: world,
        });
    let context = userContext(users.frank, spaceId, { environment: world });
    const execute = <Object extends typeof credential, Name extends CallableName<Object>>(
        object: Object,
        name: Name,
        input: NoInfer<RequestInput<Object, Name>>,
    ) => serve(object).then((store) => request(store, object, name, spaceId, input, context));
    // restore within the declared window
    const created = await execute(handled, "create", {
        custodian: principal.user.reference(Scope.universe.id, users.grace),
        value: "hunter2",
    });
    await execute(handled, "delete", { id: created.id, revision: created.revision });
    const restored = await execute(handled, "restore", { id: created.id });
    expect(restored.deletedAt).toBeNull();

    // refuse restoring past the declared window
    const lapsed = await execute(handled, "create", {
        custodian: principal.user.reference("universe", users.grace),
        value: "old",
    });
    await execute(handled, "delete", { id: lapsed.id, revision: lapsed.revision });
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(credential.table)
                .set({ deletedAt: clock.now() - 120_000 })
                .where(eq(credential.table.id, lapsed.id)),
    );
    expect(await refusal(execute(handled, "restore", { id: lapsed.id }))).toEqual([
        "PRECONDITION_FAILED",
        "RECOVERY_BLOCKED",
        "cannot restore credential: past its recovery window",
    ]);

    // reserve purging to the custodian, even for the owner deleting and restoring
    await execute(handled, "delete", { id: created.id, revision: restored.revision });
    expect(await refusal(execute(handled, "purge", { id: created.id }))).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'credential.purge' is forbidden: user 'universe/${users.frank}' cannot purge credential '${spaceId}/${created.id}'`,
    ]);

    // refuse a record-retaining purge without a handler destroying the content
    context = userContext(users.grace, spaceId, { environment: world });
    await expect(execute(credential, "purge", { id: created.id })).rejects.toThrow(
        new TypeError(
            "object credential keeps purged records, so its purge must destroy their content",
        ),
    );

    // destroy the value and retain the record, marked purged
    await execute(handled, "purge", { id: created.id });
    const purged = await database
        .snapshot()
        .read(credential.table)
        .findFirst({ where: { id: created.id } });
    // record the owner as the deleter and the custodian as the last writer
    expect(purged).toEqual({
        ...created,
        value: null,
        revision: 5,
        updatedAt: clock.now(),
        updatedBy: principal.user.reference("universe", users.grace),
        deletedAt: clock.now(),
        deletedBy: principal.user.reference("universe", users.frank),
        purgedAt: clock.now(),
    });

    // refuse purging and restoring a purged record
    expect(await refusal(execute(handled, "purge", { id: created.id }))).toEqual([
        "PRECONDITION_FAILED",
        "PURGE_BLOCKED",
        "cannot purge credential: already purged",
    ]);
    context = userContext(users.frank, spaceId, { environment: world });
    expect(await refusal(execute(handled, "restore", { id: created.id }))).toEqual([
        "PRECONDITION_FAILED",
        "PURGE_BLOCKED",
        "cannot restore credential: purged",
    ]);

    // purge the lapsed record as the system, through its handler, once
    const store = await serve(handled);
    const later = clock.now() + 120_000;
    await simulation.jump(later);
    await settleControl(store);
    await settleControl(store);
    expect(await auditedActions(database, "component")).toEqual(["credential.purge"]);
    const [record] = await database
        .select({ value: credential.table.value, purgedAt: credential.table.purgedAt })
        .from(credential.table)
        .where(eq(credential.table.id, lapsed.id));
    expect(record).toEqual({ value: null, purgedAt: later });

    // purge the next deletion once its window ends, and not a millisecond before
    const pending = await execute(handled, "create", {
        custodian: principal.user.reference(Scope.universe.id, users.grace),
        value: "later",
    });
    await execute(handled, "delete", { id: pending.id, revision: pending.revision });
    const deleted = clock.now();
    const window = 60_000;
    await simulation.jump(deleted + window - 1);
    await settleControl(store);
    const early = await auditedActions(database, "component");
    await simulation.jump(deleted + window);
    await settleControl(store);
    expect([early, await auditedActions(database, "component")]).toEqual([
        ["credential.purge"],
        ["credential.purge", "credential.purge"],
    ]);
});

/** Drawers holding letters, trashed with their letters on delete. */
const drawer = defineObject(
    {
        name: "drawer",
        plural: "drawers",
        title: t`${plural(argument("count"), { one: "drawer", other: "drawers" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
        traits: [controlled()],
    },
    (method) => ({
        create: method.create({ fields: [] }),
        delete: method.delete(),
    }),
);

/** Letters in a drawer that keep their record after a purge, trashed with their drawer. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: { text: field.string().optional() },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        traits: [
            nested({ in: drawer, delete: "trash", add: "write" }),
            trashable({ within: { minutes: 1 }, by: "write", retain: "record" }),
        ],
    },
    (method) => ({
        create: method.create({ fields: ["text"] }),
    }),
);

test("discard after purge", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // serve drawers and letters as frank in a space, a letter's purge destroying its text
    const purging = letter.implement({
        methods: {
            purge: async (target, next) => {
                await target.update({ text: null });

                return next();
            },
        },
    });
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { drawer, letter }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const database = storage.database;
    await openSpace(database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        principal: spacePrincipal(spaceId),
        servers: serversOf([drawer, purging]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: drawer.package },
        environment: world,
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const made = await request(store, drawer, "create", spaceId, {}, context);
    const written = await request(
        store,
        letter,
        "create",
        spaceId,
        { parent: { id: made.id }, text: "secret" },
        context,
    );
    await request(
        store,
        letter,
        "delete",
        spaceId,
        { id: written.id, revision: written.revision },
        context,
    );

    // discard the trashed letter as its installation, refused until purged, then removed
    const discard = () =>
        store.mutate(store.as(letter), {
            id: RequestId.create(world),
            calls: [letter.call("discard", letter.target({ scope: spaceId, id: written.id }))],
        });
    const kept = await refusal(discard());
    await request(store, letter, "purge", spaceId, { id: written.id }, context);
    await discard();
    const remaining = await database.select({ id: letter.table.id }).from(letter.table);
    expect([kept, remaining]).toEqual([
        ["PRECONDITION_FAILED", "PURGE_BLOCKED", "cannot discard letter: not purged"],
        [],
    ]);
});

/** A folder of pages, trashed and restored with them. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        traits: [trashable({ within: { days: 30 }, by: "manage", purge: "manage" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

test("order live folders without their deletion time", () => {
    const sorts = folder.sorts({}, new RelationGraph([])).map(({ name }) => name);

    expect({ sorts, times: folder.recordTimes().map(({ name }) => name) }).toEqual({
        sorts: ["access", "createdAt", "updatedAt"],
        times: ["createdAt", "updatedAt", "deletedAt"],
    });
});

/** A page of a folder, going to the trash with its folder. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        traits: [
            nested({ in: folder, delete: "trash", add: "manage" }),
            trashable({ within: { days: 30 }, by: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create() }),
);

/** Folders and their pages. */
const pagesPackage = definePackage({
    ...testIdentity,
    objects: [folder, page],
});

test("trash and restore with children", async () => {
    // serve alice's folder with two pages, one trashed on its own first
    await using objects = await TestObjectStore.open({
        packages: [pagesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000300"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(pagesPackage);
    const scope = objects.scope;
    const input = () => ({
        spaceId: scope,
    });
    const kept = await client.folder.create({ ...input(), name: "Plans" });
    await client.page.create({ ...input(), parent: { id: kept.id }, title: "First" });
    const second = await client.page.create({
        ...input(),
        parent: { id: kept.id },
        title: "Second",
    });
    await client.page.delete({ ...input(), id: second.id });

    // trash the folder, then restore it
    await client.folder.delete({ ...input(), id: kept.id });
    const trashed = await objects.database.select().from(page.table);
    const listed = await client.page.findMany({ scope, deleted: "only" });
    const got = await client.page.get({ scope, id: second.id });
    const [folderRow] = await objects.database.select().from(folder.table);
    const refused = await refusal(
        client.page.create({ ...input(), parent: { id: kept.id }, title: "Third" }),
    );
    await client.folder.restore({ ...input(), id: kept.id });
    const restored = await objects.database.select().from(page.table);

    // purge the folder from the trash with its pages
    await client.folder.delete({ ...input(), id: kept.id });
    await client.folder.purge({ ...input(), id: kept.id });
    const purged = await objects.database.select().from(page.table);

    // trash the first page with the folder and restore it alone, the second staying trashed
    const folderDeleted = folderRow?.deletedAt;
    const secondDeleted = trashed.find((row) => row.id === second.id)?.deletedAt;
    expect({
        trashed: deletedAt(trashed),
        listed: listed.map((each) => each.title),
        got: got.title,
        refused,
        restored: deletedAt(restored),
        purged,
    }).toEqual({
        trashed: [
            ["First", folderDeleted],
            ["Second", secondDeleted],
        ],
        listed: ["Second"],
        got: "Second",
        refused: [
            "PRECONDITION_FAILED",
            "OBJECT_BLOCKED",
            `cannot add to folder '${kept.id}': in the trash`,
        ],
        restored: [
            ["First", "live"],
            ["Second", secondDeleted],
        ],
        purged: [],
    });
});

/** A shelf, whose deletion has a permission that its books lack. */
const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        access: { permissions: { clear: through("scope", "manage") } },
        traits: [trashable({ within: { days: 30 }, by: "clear" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** A book of a shelf, going to the trash with it. */
const book = defineObject(
    {
        name: "book",
        plural: "books",
        title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        traits: [
            nested({ in: shelf, delete: "trash", add: "manage" }),
            trashable({ within: { days: 30 }, by: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create() }),
);

/** Shelves and their books. */
const booksPackage = definePackage({ ...testIdentity, objects: [shelf, book] });

test("declare trash permissions", () => {
    // declare a trash with a permission for each method
    const { methods } = defineObject({
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [
            trashable({
                within: { days: 30 },
                by: "write",
                restore: "read",
                purge: "manage",
            }),
            shareable({}),
        ],
    });

    const { delete: remove, restore, purge } = methods;
    expect([remove, restore, purge].map(({ permission }) => permission)).toEqual([
        "write",
        "read",
        "manage",
    ]);
});

test("trash and restore children without the parent's permission", async () => {
    // serve alice's shelf with a book
    await using objects = await TestObjectStore.open({
        packages: [booksPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000302"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(booksPackage);
    const input = { spaceId: objects.scope };
    const { id } = await client.shelf.create({ ...input, name: "Novels" });
    await client.book.create({ ...input, parent: { id }, title: "First" });
    const read = async () => deletedAt(await objects.database.select().from(book.table));

    // move the book with its shelf, both ways
    await client.shelf.delete({ ...input, id });
    const trashed = await read();
    const [row] = await objects.database.select().from(shelf.table);
    await client.shelf.restore({ ...input, id });
    expect({ trashed, restored: await read() }).toEqual({
        trashed: [["First", row?.deletedAt]],
        restored: [["First", "live"]],
    });
});

test("purge a folder with its pages once their time passed", async () => {
    // trash a folder with a page, beside a page trashed on its own
    const simulation = testSimulation();
    await using objects = await TestObjectStore.open({
        simulation,
        packages: [pagesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000301"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(pagesPackage);
    const input = { spaceId: objects.scope };
    const [left, kept] = [
        await client.folder.create({ ...input, name: "Left" }),
        await client.folder.create({ ...input, name: "Kept" }),
    ];
    await client.page.create({ ...input, parent: { id: left.id }, title: "With its folder" });
    const own = await client.page.create({ ...input, parent: { id: kept.id }, title: "Alone" });
    await client.folder.delete({ ...input, id: left.id });
    await client.page.delete({ ...input, id: own.id });

    // purge them after the window, without a failure of a page that went with its folder
    await simulation.jump(simulation.clock.now() + 31 * 86_400_000);
    await settleControl(objects.store);
    const folders = await objects.database.select().from(folder.table);
    const pages = await objects.database.select().from(page.table);
    expect({ folders: folders.map(({ name }) => name), pages }).toEqual({
        folders: ["Kept"],
        pages: [],
    });
});

test("trash a folder from a device, its pages trashed with it", async () => {
    // serve alice's folder with a page, and follow her space on a device through the store
    await using objects = await TestObjectStore.open({
        packages: [pagesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000301"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { environment, scope } = objects;
    const alice = objects.as(users.alice).client(pagesPackage);
    const kept = await alice.folder.create({ spaceId: scope, name: "Plans" });
    await alice.page.create({ spaceId: scope, parent: { id: kept.id }, title: "First" });
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { folder, page });
    const device = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { folder, page },
        scope,
        caller,
        remote: objects.store.asRemote(Caller.of(caller)),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
    });
    for (const object of [folder, page]) {
        await device.$collection(object).findMany().subscribe().ready;
    }

    // trash the folder on the device, predicting only the folder's own trash
    await device.folder.delete({ id: kept.id });
    const pages = await objects.database.select().from(page.table);
    const [folderRow] = await objects.database.select().from(folder.table);

    // expect the home to trash the page with the folder, and nothing to fail on the device
    expect({
        pages: deletedAt(pages),
        exceptions: worldTelemetry(environment).exceptions(),
    }).toEqual({
        pages: [["First", folderRow?.deletedAt]],
        exceptions: [],
    });
});

test("undo and redo the trash of a folder with its pages from a device", async () => {
    // serve alice's folder with two pages, one trashed on its own first, to her device
    await using objects = await TestObjectStore.open({
        packages: [pagesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000301"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { environment, scope } = objects;
    const alice = objects.as(users.alice).client(pagesPackage);
    const kept = await alice.folder.create({ spaceId: scope, name: "Plans" });
    await alice.page.create({ spaceId: scope, parent: { id: kept.id }, title: "First" });
    const second = await alice.page.create({
        spaceId: scope,
        parent: { id: kept.id },
        title: "Second",
    });
    await alice.page.delete({ spaceId: scope, id: second.id });
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    await DeviceReplica.migrate(storage.database, scope, { folder, page });
    const device = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { folder, page },
        scope,
        caller,
        remote: objects.store.asRemote(Caller.of(caller)),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await device.$close();
    });
    for (const object of [folder, page]) {
        await device.$collection(object).findMany().subscribe().ready;
    }

    // trash the folder, undo it, then redo it, reading the live titles after each
    const live = async () => [
        ...(await alice.folder.findMany({ scope })).map(({ name }) => name),
        ...(await alice.page.findMany({ scope })).map(({ title }) => title),
    ];
    await device.folder.delete({ id: kept.id });
    const trashed = await live();
    await device.$undoStack.undo();
    const undone = await live();
    await device.$undoStack.redo();

    // expect the page trashed on its own to stay in the trash throughout
    expect([trashed, undone, await live()]).toEqual([[], ["Plans", "First"], []]);
});

test("record only the parent deletion", async () => {
    // serve alice's folder with a page, and trash the folder as her
    await using objects = await TestObjectStore.open({
        packages: [pagesPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000301"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(pagesPackage);
    const input = () => ({
        spaceId: objects.scope,
    });
    const folderCreated = await client.folder.create({ ...input(), name: "Plans" });
    await client.page.create({
        ...input(),
        parent: { id: folderCreated.id },
        title: "First",
    });
    await client.folder.delete({ ...input(), id: folderCreated.id });

    // read the recorded deletions
    const recorded = await objects.store.events.query(
        call.eventKind(),
        { scopes: [objects.scope] },
        { limit: 100 },
    );
    const calls = recorded.events.map((event) => CallEvent.parse(event.data));
    const deletions = calls.filter((each) => each.method.endsWith(".delete"));

    // expect alice's deletion of the folder alone, the page's deletion taking effect within it
    expect(
        deletions.map((each) => ({
            method: each.method,
            caller: each.execution.context.caller.subject.id,
        })),
    ).toEqual([{ method: "folder.delete", caller: users.alice }]);
});

test("refuse invalid child trash", () => {
    // validate a note type under the folder with a given trash, as serving it does
    expect([
        refusalOf(() => declareNote(undefined)),
        refusalOf(() => declareNote({ within: { days: 7 }, by: "manage" })),
    ]).toEqual([
        "object note moves to the trash with its parent, so both must have a trash",
        "object note moves to the trash with its parent, so it must stay restorable as long as its parent",
    ]);
});

/** Declare notes trashed with their folder, with a trash of their own or none. */
function declareNote(trash: { within: { days: number }; by: "manage" } | undefined) {
    return defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: {},
        traits: [
            nested({ in: folder, delete: "trash", add: "manage" }),
            shareable({}),
            ...(trash === undefined ? [] : [trashable(trash)]),
        ],
    }).requireValid();
}

/** Read the message a declaration throws. */
function refusalOf(declare: () => unknown): string {
    try {
        declare();

        return "declared";
    } catch (error) {
        return error instanceof TypeError ? error.message : "not a type error";
    }
}

/** List pages by title with their deletion time, or live. */
function deletedAt(rows: readonly { readonly title: string; readonly deletedAt: number | null }[]) {
    return rows
        .map((row) => [row.title, row.deletedAt === null ? "live" : row.deletedAt] as const)
        .toSorted((left, right) => left[0].localeCompare(right[0]));
}

/** An order, deleted to a trash. */
const order = defineObject(
    {
        name: "order",
        plural: "orders",
        title: t`${plural(argument("count"), { one: "order", other: "orders" })}`,
        scope: space,
        fields: { name: field.string(schema.string().min(1)) },
        traits: [trashable({ within: { days: 30 }, by: "manage" }), shareable({})],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** A notice about an order, which stays in the trash until the notice is sent. */
const dispatch = defineObject(
    {
        name: "dispatch",
        plural: "dispatches",
        title: t`${plural(argument("count"), { one: "dispatch", other: "dispatches" })}`,
        scope: space,
        fields: { isSent: field.boolean().default(false) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        on: [{ object: order, by: "read" }],
        traits: [
            nested({
                in: "any",
                add: "read",
                block: { where: { isSent: false }, reason: t`The notice is not sent yet.` },
            }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "read" }),
        update: method.update({ permission: "write", fields: ["isSent"] }),
    }),
);

/** Orders and their notices. */
const ordersPackage = definePackage({ ...testIdentity, objects: [order, dispatch] });

test("leave an object with an unsent notice in the trash", async () => {
    // delete orders with an unsent notice, with a sent one and without one
    const simulation = testSimulation();
    await using objects = await TestObjectStore.open({
        simulation,
        packages: [ordersPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000302"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(ordersPackage);
    const { scope } = objects;
    const input = { spaceId: scope };
    const made = async (name: string, isSent?: boolean) => {
        const { id } = await client.order.create({ ...input, name });
        const notice =
            isSent === undefined
                ? undefined
                : await client.dispatch.create({
                      ...input,
                      parent: order.reference(scope, id),
                      isSent,
                  });
        await client.order.delete({ ...input, id });

        return { ...input, id, notice: { ...input, id: notice?.id ?? "" } };
    };
    const waiting = await made("Waiting", false);
    const restored = await made("Restored", false);
    await made("Sent", true);
    await made("Plain");

    // purge after the window, and refuse a person's purge
    const names = async () =>
        (await objects.database.select().from(order.table)).map(({ name }) => name).toSorted();
    await simulation.jump(simulation.clock.now() + 31 * 86_400_000);
    await settleControl(objects.store);
    const later = await names();
    const refused = await refusal(client.order.purge({ ...input, id: waiting.id }));

    // read the notices of each order in the trash by their index in SQLite
    const { database } = objects;
    const [purge] = order.traitControllers([order, dispatch]);
    const trigger = ObjectController.trigger(order, present(purge, "the purge"));
    if (database.dialect === "sqlite" && "table" in trigger) {
        const due = new Now().minus({ days: 30 });
        const where = ControlLoop.matching(trigger, { scope }, { [due.placeholder]: 0 });
        const steps = await database.transaction((transaction) =>
            transaction.execute(
                sql`EXPLAIN QUERY PLAN SELECT * FROM ${order.table} WHERE ${where}`,
                schema.looseObject({ detail: schema.string() }),
            ),
        );
        expect(steps.at(-1)?.detail).toBe(
            "SEARCH destack__object__dispatch USING INDEX destack__object__dispatch_parent (parent_id=?)",
        );
    }

    // restore one past the window, and send the other's notice
    await client.order.restore({ ...input, id: restored.id });
    await client.dispatch.update({ ...waiting.notice, isSent: true });
    await settleControl(objects.store);
    expect({ later, refused, left: await names() }).toEqual({
        later: ["Restored", "Waiting"],
        refused: [
            "PRECONDITION_FAILED",
            "PARENT_BLOCKED",
            "cannot purge order: an object inside blocks it",
        ],
        left: ["Restored"],
    });
});
