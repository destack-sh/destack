import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { none, principal, relation, through } from "@destack/access";
import { Composite, defineDatabase, type Stored, TABLE, type Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { RequestId, ObjectReference, Scope, Subject } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { defineObject, field, type ObjectType, tablesOf } from "../index.ts";
import { request } from "../../tests/fixture/request.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

/** The space with the markers. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000007");

/** Labels a marker may point at. */
const label = defineObject(
    {
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create({ fields: [] }) }),
);

/** Notes a marker may not point at. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create({ fields: [] }) }),
);

/** Markers pointing at a label each, by its reference. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            target: field.reference([label]),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create({ fields: ["target"] }),
        list: method.list(),
    }),
);

test("store a reference's columns", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // open the space's store of labels, notes and markers
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { label, note, marker }, tables: [] }],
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
        servers: serversOf([label, note, marker]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: marker.package },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const create = (target: ObjectReference) =>
        request(
            store,
            marker,
            "create",
            spaceId,
            {
                requestId: RequestId.create(world),
                target: Subject.object(target),
            },
            context,
        );

    // mark two of frank's labels, one of them twice, and refuse a note
    const labeled = async () => {
        const { id } = await request(store, label, "create", spaceId, {}, context);

        return label.reference(spaceId, id);
    };
    const first = await labeled();
    const second = await labeled();
    await create(first);
    await create(first);
    await create(second);
    const refused = await refusal(create(note.reference(spaceId, note.generateId(world))));

    // list the first label's markers by its key, reading each target back
    const listed = await request(
        store,
        marker,
        "list",
        spaceId,
        { where: { target: Subject.object(first) } },
        context,
    );
    expect({
        refused,
        targets: listed.items.map((row) => row.target),
    }).toEqual({
        refused: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            'invalid input: target.type: invalid input: expected "label"',
        ],
        targets: [first, first],
    });
});

test("define two types referring to each other through later targets", () => {
    // refer to the book before it exists, as modules that import each other do
    const chapter = defineObject(
        {
            name: "chapter",
            plural: "chapters",
            title: t`${plural(argument("count"), { one: "chapter", other: "chapters" })}`,
            scope: space,
            fields: {
                book: field
                    .reference((): ObjectType => book, { delete: "keep" })
                    .local()
                    .optional()
                    .inverse("chapters"),
            },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({ create: method.create({ title: t.context("action")`New chapter` }) }),
    );

    // declare the chapter's creation before the book exists, as a module does
    const create = chapter.action("create");
    const book = defineObject(
        {
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
            scope: space,
            fields: { opening: field.reference((): ObjectType => chapter).optional() },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({ create: method.create() }),
    );

    // resolve each reference's type once both exist
    expect({
        inputs: create.inputs.map(({ name }) => name),
        chapter: constantsOf(chapter.table[TABLE].composites["book"]),
        book: constantsOf(book.table[TABLE].composites["opening"]),
    }).toEqual({
        inputs: ["book", "labels"],
        chapter: { packageId: book.package.id, type: "book" },
        book: { packageId: chapter.package.id, type: "chapter" },
    });
});

test("index a reference to one type by its identifier", () => {
    // refer to a project, one task type declaring its own index on the project
    const project = defineObject(
        {
            name: "project",
            plural: "projects",
            title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({ create: method.create({ fields: [] }) }),
    );
    const task = (name: string, isIndexed: boolean) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
                scope: space,
                fields: { project: field.reference(project) },
                ...(isIndexed
                    ? { constraints: { byProject: { kind: "index", on: ["project"] } } }
                    : {}),
                access: { permissions: { read: through("project", "read"), write: none() } },
            },
            (method) => ({ create: method.create({ permission: "read", fields: ["project"] }) }),
        );
    // expect one index on the project column in each, the declared one kept alone
    expect({
        task: projectIndexes(task("task", false).table),
        indexed: projectIndexes(task("chore", true).table),
    }).toEqual({ task: ["task_project_id"], indexed: ["chore_by_project"] });
});

test("index a local reference to any type with its row's scope", () => {
    // refer to any object beside the remark
    const remark = defineObject(
        {
            name: "remark",
            plural: "remarks",
            title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
            scope: space,
            fields: { about: field.reference().local() },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({ create: method.create({ permission: "read" }) }),
    );
    const names = remark.table[TABLE].constraints("sqlite").map((constraint) => constraint.name);

    // expect its index, which reads the row's scope as the reference stores none
    expect(names.filter((name) => name?.includes("about") === true)).toEqual(["remark_about_id"]);
    expect(Object.hasOwn(remark.table[TABLE].columns, "aboutScope")).toBe(false);
});

/** List the names of a table's indexes on its project column. */
function projectIndexes(table: Table): string[] {
    return table[TABLE]
        .constraints("sqlite")
        .flatMap((constraint) => (constraint.kind === "index" ? [constraint.name] : []))
        .filter((name) => /project/iu.test(name));
}

/** Read a stored value's constant parts, none for a variant. */
function constantsOf(stored: Stored | undefined): Readonly<Record<string, string>> | undefined {
    return stored instanceof Composite ? stored.constants : undefined;
}
