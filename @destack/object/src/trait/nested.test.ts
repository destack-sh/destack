import { RequestId, Scope } from "@destack/sync";
import { serversOf, testEvents, testSimulation } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { principal, accessRelationship, Relationship, through } from "@destack/access";
import { defineDatabase, eq, Table } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { subjectContext, testCallKey } from "@destack/object/test";
import { defineObject, field, nested, tablesOf } from "../index.ts";
import { ObjectStore } from "../server/store.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { request } from "../../tests/fixture/request.ts";
import objectPackage from "../package.ts";
import { TestDatabase } from "@destack/db/test";
import { schema, Uuid } from "@destack/schema";
import { comment, folder, objectDatabase, task } from "../../tests/fixture/schema.ts";

/** The space containing the objects. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

test("store and delete trees", async () => {
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;
    const now = world.clock.now();
    const record = { scope: spaceId, createdAt: now, updatedAt: now };

    // comment on a task, relating a viewer to each
    const taskId = schema.identifier("task").parse(`task-${Uuid.v7(world)}`);
    const commentId = schema.identifier("comment").parse(`comment-${Uuid.v7(world)}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(task.table).values(
                Table.completeRow(
                    task.table,
                    Table.values(task.table, {
                        ...record,
                        id: taskId,
                        owner: principal.user.reference(Scope.universe.id, users.owner),
                        title: "Plan",
                    }),
                ),
            ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(comment.table).values({
                ...record,
                id: commentId,
                parentId: taskId,
                text: "Looks good",
            }),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessRelationship).values(
                [task.reference(spaceId, taskId), comment.reference(spaceId, commentId)]
                    .map((object) =>
                        Relationship.encode({
                            id: schema
                                .identifier("relationship")
                                .parse(`relationship-${Uuid.v7(world)}`),
                            object,
                            relation: "viewer",
                            subject: principal.user.reference("universe", users.bob),
                            createdAt: record.createdAt,
                            expiresAt: null,
                        }),
                    )
                    .map((each) =>
                        Table.completeRow(
                            accessRelationship,
                            Table.values(accessRelationship, each),
                        ),
                    ),
            ),
    );

    // delete the comments with the task, and the relationships of both
    await database.transaction(
        async (transaction) =>
            await transaction.delete(task.table).where(eq(task.table.id, taskId)),
    );
    expect([
        await database.select().from(comment.table),
        await database.select().from(accessRelationship),
    ]).toEqual([[], []]);

    // nest a folder under a root folder of the same type
    const root = schema.identifier("folder").parse(`folder-${Uuid.v7(world)}`);
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(folder.table)
                .values(
                    Table.completeRow(
                        folder.table,
                        Table.values(folder.table, { ...record, id: root, name: "Work" }),
                    ),
                ),
    );
    await database.transaction(
        async (transaction) =>
            await transaction.insert(folder.table).values({
                ...record,
                id: schema.identifier("folder").parse(`folder-${Uuid.v7(world)}`),
                parentId: root,
                name: "Projects",
            }),
    );
    const children = await database
        .select()
        .from(folder.table)
        .where(eq(folder.table.parentId, root));
    expect(children.map((row) => row.name)).toEqual(["Projects"]);
    expect([comment.parent?.object, folder.parent?.object]).toEqual([task, folder]);
});

/** Shelves anyone with the space's write permission fills. */
const shelf = defineObject(
    {
        name: "shelf",
        plural: "shelves",
        title: t`${plural(argument("count"), { one: "Shelf", other: "Shelves" })}`,
        scope: space,
        fields: { name: field.string() },
        access: { permissions: ["write"] },
    },
    (method) => ({ create: method.create() }),
);

/** Books on a shelf, which keeps its books while it has any. */
const book = defineObject(
    {
        name: "book",
        plural: "books",
        title: t`${plural(argument("count"), { one: "Book", other: "Books" })}`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: { write: through("parent", "write") } },
        traits: [nested({ in: shelf, delete: "restrict", add: "write" })],
    },
    (method) => ({ create: method.create() }),
);

test("refuse a child of a missing parent", async () => {
    // serve the shelves and books to the space, which may write every shelf
    const world = testSimulation().environment("test");
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { shelf, book }, tables: [] }],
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
        servers: serversOf([shelf, book]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: shelf.package },
    });
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const context = subjectContext(spacePrincipal(spaceId), spaceId, {
        environment: world,
        signal: controller.signal,
    });

    // put a book on a shelf, then refuse one on a shelf that does not exist
    const missing = `shelf-${Uuid.v7(world)}`;
    const create = (parent: string) =>
        request(
            store,
            book,
            "create",
            spaceId,
            { requestId: RequestId.create(world), parent: { id: parent }, title: "Dune" },
            context,
        );
    const kept = await request(
        store,
        shelf,
        "create",
        spaceId,
        { requestId: RequestId.create(world), name: "Fiction" },
        context,
    );
    const shelved = await create(kept.id);
    const refused = await refusal(create(missing));
    expect([shelved.parent.id, refused]).toEqual([
        kept.id,
        ["NOT_FOUND", "NOT_FOUND", `shelf '${missing}' not found`],
    ]);
});
