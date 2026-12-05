import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { none, principal, relation, through } from "@destack/access";
import { defineDatabase, TABLE, type Table } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { RequestId, ObjectReference, Scope, Subject } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { defineObject, field, tablesOf } from "../index.ts";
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
        title: t`${plural(argument("count"), { one: "Label", other: "Labels" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create("write", { fields: [] }) }),
);

/** Notes a marker may not point at. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({ create: method.create("write", { fields: [] }) }),
);

/** Markers pointing at a label each, by its reference. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "Marker", other: "Markers" })}`,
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
        create: method.create("write", {
            fields: ["target"],
        }),
        list: method.list("read"),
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
        database: storage.database,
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

test("index references read by access", () => {
    // read tasks through their project, one task type declaring its own index on the project
    const project = defineObject(
        {
            name: "project",
            plural: "projects",
            title: t`${plural(argument("count"), { one: "Project", other: "Projects" })}`,
            scope: space,
            fields: { owner: field.reference(principal.user).caller() },
            access: { permissions: { read: relation("owner"), write: relation("owner") } },
        },
        (method) => ({ create: method.create("write", { fields: [] }) }),
    );
    const task = (name: string, isIndexed: boolean) =>
        defineObject(
            {
                name,
                plural: `${name}s`,
                title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
                scope: space,
                fields: { project: field.reference(project) },
                ...(isIndexed
                    ? { constraints: { byProject: { kind: "index", on: ["project"] } } }
                    : {}),
                access: { permissions: { read: through("project", "read"), write: none() } },
            },
            (method) => ({ create: method.create("read", { fields: ["project"] }) }),
        );
    // expect one index on the project column in each, the declared one kept alone
    expect({
        task: projectIndexes(task("task", false).table),
        indexed: projectIndexes(task("chore", true).table),
    }).toEqual({ task: ["task_project"], indexed: ["chore_by_project"] });
});

/** List the names of a table's indexes on its project column. */
function projectIndexes(table: Table): string[] {
    return table[TABLE]
        .constraints("sqlite")
        .flatMap((constraint) => (constraint.kind === "index" ? [constraint.name] : []))
        .filter((name) => /project/iu.test(name));
}
