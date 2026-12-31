import {
    AccessContext,
    Caller,
    intersection,
    principal,
    relation,
    Role,
    through,
} from "@destack/access";
import { TABLE } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { nth } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { users } from "../../tests/fixture/user.ts";
import {
    archivable,
    defineObject,
    definePackage,
    field,
    nested,
    shareable,
    trashable,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { CallSite } from "./site.ts";

/** The package declaring the projects. */
const PROJECTS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b8",
    name: "@example/projects",
    version: "2026.9.0",
});

/** The space of the projects. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000310",
);

/** Marks on any object, for everybody who reads it. */
const mark = defineObject(
    {
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
        scope: [principal.space],
        fields: { text: field.string() },
        constraints: { text: { kind: "unique", on: ["parent", "text"] } },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "mark") },
        },
        traits: [nested({ in: "any", add: "mark" })],
    },
    (method) => ({
        create: method.create(),
        record: method.create({ visibility: "installation" }),
        remove: method.delete({ key: ["parent", "text"] }),
    }),
    { package: PROJECTS },
);

/** A person's own alarms on any object. */
const alarm = defineObject(
    {
        name: "alarm",
        plural: "alarms",
        title: t`${plural(argument("count"), { one: "alarm", other: "alarms" })}`,
        scope: [principal.space],
        fields: { owner: field.subject().caller() },
        access: {
            permissions: { write: intersection(relation("owner"), through("parent", "wake")) },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "wake" })],
    },
    (method) => ({ create: method.create() }),
    { package: PROJECTS },
);

/** Projects with a trash and an archive. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        fields: { name: field.string() },
        attachments: [mark.attach({ by: "read" }), alarm.attach({ by: "read" })],
        traits: [
            archivable({ by: "write" }),
            trashable({ within: { days: 30 }, by: "write" }),
            shareable({}),
        ],
    },
    (method) => ({ create: method.create(), createMany: method.createMany({ fields: ["name"] }) }),
    { package: PROJECTS },
);

/** Tasks that refer to projects, by a foreign key or keeping the reference. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string().default(""),
            project: field.reference(project).optional(),
            second: field.reference(project).optional(),
            origin: field.reference(project, { delete: "keep" }).optional(),
            source: field.reference(project, { delete: "keep" }).optional(),
            target: field.reference(project, { delete: "keep" }).optional(),
        },
        traits: [nested({ in: project, add: "write", optional: true }), shareable({})],
    },
    (method) => ({ list: method.list(), create: method.create(), update: method.update() }),
    { package: PROJECTS },
);

/** A person's own bookmarks of projects. */
const bookmark = defineObject(
    {
        name: "bookmark",
        plural: "bookmarks",
        title: t`${plural(argument("count"), { one: "bookmark", other: "bookmarks" })}`,
        scope: [principal.space],
        fields: {
            owner: field.subject().caller(),
            project: field.reference(project, { delete: "cascade" }),
        },
        access: { permissions: { write: relation("owner") }, reserved: ["write"] },
    },
    (method) => ({ create: method.create() }),
    { package: PROJECTS },
);

/** The projects with what attaches and refers to them. */
const projects = definePackage(
    { ...testIdentity, objects: [mark, alarm, project, task, bookmark] },
    { package: PROJECTS },
);

/** Serve a space with a project in each phase to its owner. */
async function serveProjects() {
    // open the space
    const objects = await TestObjectStore.open({
        packages: [projects, objectPackage],
        scope: SPACE,
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(projects);

    // create a project in each phase
    const live = await alice.project.create({ scope, name: "Live" });
    const archived = await alice.project.create({ scope, name: "Archived" });
    const trashed = await alice.project.create({ scope, name: "Trashed" });
    await alice.project.archive({ scope, id: archived.id });
    await alice.project.delete({ scope, id: trashed.id });

    return { objects, scope, alice, live, archived, trashed };
}

/** The refusal of a call. */
const blocked = (message: string) => ["PRECONDITION_FAILED", "OBJECT_BLOCKED", message];

/** The answer for an object that is not there. */
const absent = (id: string) => ["NOT_FOUND", "OBJECT_NOT_FOUND", `project '${id}' not found`];

test("add to an object in each phase", async () => {
    const { objects, scope, alice, live, archived, trashed } = await serveProjects();
    await using _objects = objects;

    // mark each project, and set an alarm on it
    const marks: unknown[] = [];
    const alarms: unknown[] = [];
    for (const { id } of [live, archived, trashed]) {
        const parent = project.reference(scope, id);
        marks.push(await refusal(alice.mark.create({ scope, parent, text: "New" })));
        alarms.push(await refusal(alice.alarm.create({ scope, parent })));
    }

    // allow the person's own in the archive
    const inTrash = blocked(`cannot add to project '${trashed.id}': in the trash`);
    expect({ marks, alarms }).toEqual({
        marks: ["done", blocked(`cannot add to project '${archived.id}': archived`), inTrash],
        alarms: ["done", "done", inTrash],
    });
});

test("add to a trashed object from code", async () => {
    const { objects, scope, trashed } = await serveProjects();
    await using _objects = objects;

    // mark it by each method, from a client and from the code of an installation
    const alice = AccessContext.of(
        Caller.of(principal.user.reference(Scope.universe.id, users.alice)),
        objects.store.clock.now(),
    );
    const parent = project.reference(scope, trashed.id);
    const add = async (name: "create" | "record", site: CallSite) => {
        const calls = [mark.call(name, { scope, parent, text: "New" })];
        const id = RequestId.create(objects.store.environment);

        return await refusal(objects.store.mutate(alice, { id, calls }, { site }));
    };
    const installed: CallSite = { kind: "installation" };
    const answers = {
        client: [await add("create", CallSite.client), await add("record", CallSite.client)],
        installed: [await add("create", installed), await add("record", installed)],
    };

    const inTrash = blocked(`cannot add to project '${trashed.id}': in the trash`);
    const unknown = [
        "BAD_REQUEST",
        "METHOD_INVALID",
        "'mutating' method 'mark.record' is invalid: unknown",
    ];
    expect(answers).toEqual({ client: [inTrash, unknown], installed: [inTrash, "done"] });
});

test("refer to an object in each phase", async () => {
    const { objects, scope, alice, live, archived, trashed } = await serveProjects();
    await using _objects = objects;

    // refer to each project by both kinds of reference
    const created: unknown[] = [];
    const bookmarks: unknown[] = [];
    for (const { id } of [live, archived, trashed]) {
        const reference = project.reference(scope, id);
        bookmarks.push(await refusal(alice.bookmark.create({ scope, project: reference })));
        created.push(
            await refusal(alice.task.create({ scope, project: project.reference(scope, id) })),
        );
        created.push(
            await refusal(alice.task.create({ scope, origin: project.reference(scope, id) })),
        );
    }

    // change another field of a task whose project moves to the trash later
    const linked = await alice.task.create({ scope, project: project.reference(scope, live.id) });
    await alice.project.delete({ scope, id: live.id });
    const renamed = await alice.task.update({ scope, id: linked.id, title: "Renamed" });

    const inTrash = blocked(`cannot refer to project '${trashed.id}': in the trash`);
    expect({ created, bookmarks, title: renamed.title, project: renamed.project?.id }).toEqual({
        created: ["done", "done", "done", "done", inTrash, inTrash],
        bookmarks: ["done", "done", "done"],
        title: "Renamed",
        project: live.id,
    });
});

test("refuse a trashed project on the device", async () => {
    const { objects, scope, trashed } = await serveProjects();
    await using _objects = objects;

    // follow the trash on alice's device
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const device = await objects.replicate({ mark, alarm, project, task }, { scope, caller });
    await device.project.get({ id: trashed.id });

    // refuse before asking the home
    const parent = project.reference(scope, trashed.id);
    expect([
        await refusal(device.mark.create({ parent, text: "New" }).predicted),
        await refusal(
            device.task.create({ project: project.reference(scope, trashed.id) }).predicted,
        ),
    ]).toEqual([
        blocked(`cannot add to project '${trashed.id}': in the trash`),
        blocked(`cannot refer to project '${trashed.id}': in the trash`),
    ]);
});

test("undo changes on objects out of use", async () => {
    const { objects, scope, alice, live } = await serveProjects();
    await using _objects = objects;
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const device = await objects.replicate({ mark, alarm, project, task }, { scope, caller });

    // clear a task's project and remove a mark on it
    const parent = project.reference(scope, live.id);
    const linked = await alice.task.create({ scope, project: project.reference(scope, live.id) });
    await alice.mark.create({ scope, parent, text: "Mark" });
    const marks = device.mark.findMany();
    marks.subscribe();
    await expect.poll(async () => (await marks).length).toBe(1);
    await device.task.get({ id: linked.id });
    await device.task.update({ id: linked.id, project: null });
    await device.mark.remove({ parent, text: "Mark" });

    // trash the project elsewhere, then undo both
    await alice.project.delete({ scope, id: live.id });
    await device.$undoStack.undo();
    await device.$undoStack.undo();

    expect({
        project: (await alice.task.get({ scope, id: linked.id })).project?.id,
        marks: (await alice.mark.findMany({ scope })).map(({ text }) => text),
    }).toEqual({ project: live.id, marks: ["Mark"] });
});

test("request access to an object in each phase", async () => {
    const { objects, scope, live, archived, trashed } = await serveProjects();
    await using _objects = objects;

    // request each as somebody who sees none
    const bob = objects.as(users.bob).client(objectPackage);
    const missing = "project-01996ab0-0000-7000-8000-0000000000ff";
    const answers: unknown[] = [];
    for (const id of [live.id, archived.id, trashed.id, missing]) {
        const object = project.reference(scope, id);
        answers.push(await refusal(bob.accessRequest.create({ scope, object, role: Role.VIEWER })));
    }

    // expect the last two not found
    expect(answers).toEqual(["done", "done", absent(trashed.id), absent(missing)]);
});

test("refer to an object in each phase as another person", async () => {
    // share one project with bob
    const { objects, scope, alice, live, trashed } = await serveProjects();
    await using _objects = objects;
    const parent = project.reference(scope, live.id);
    await objects
        .as(users.alice)
        .client(objectPackage)
        .relationship.create({
            object: parent,
            role: Role.EDITOR,
            subject: principal.user.reference(Scope.universe.id, users.bob),
        });

    // refer to one in the trash and to a missing one by both kinds of reference
    const missing = "project-01996ab0-0000-7000-8000-0000000000ff";
    const answersOf = async (user: typeof users.bob, within: { parent?: typeof parent }) => {
        const { task: tasks } = objects.as(user).client(projects);
        const answers: unknown[] = [];
        for (const id of [trashed.id, missing]) {
            const target = project.reference(scope, id);
            answers.push(
                await refusal(tasks.create({ scope, ...within, project: target })),
                await refusal(tasks.create({ scope, ...within, origin: target })),
            );
        }

        return answers;
    };
    const editor = await answersOf(users.bob, { parent });
    const stranger = await answersOf(users.carol, {});

    // expect no task written
    const absentProjects = [trashed.id, trashed.id, missing, missing].map((id) => [
        "NOT_FOUND",
        "REFERENCE_NOT_FOUND",
        `project '${id}' not found`,
    ]);
    const tasks = await alice.task.findMany({ scope });
    expect({ editor, stranger, tasks }).toEqual({
        editor: absentProjects,
        stranger: Array.from({ length: 4 }, () => [
            "NOT_FOUND",
            "OBJECT_NOT_FOUND",
            "task not found",
        ]),
        tasks: [],
    });
});

test("read the projects of a creation together", async () => {
    const { objects, scope, alice } = await serveProjects();
    await using _objects = objects;
    const created = await alice.project.createMany({
        scope,
        items: ["A", "B", "C", "D", "E", "F"].map((name) => ({ name })),
    });
    const ids = created.ids.map((id) => project.reference(scope, id));

    // decide the access to the parent before
    await alice.task.create({ scope, parent: nth(ids, 5) });

    // count the reads of projects while a task in one refers to five
    await objects.store.idle();
    const before = await Recording.read(objects.simulation.telemetry);
    await alice.task.create({
        scope,
        parent: nth(ids, 5),
        project: nth(ids, 0),
        second: nth(ids, 1),
        origin: nth(ids, 2),
        source: nth(ids, 3),
        target: nth(ids, 4),
    });
    const { points } = (await Recording.read(objects.simulation.telemetry)).since(before);
    const reads = points
        .filter(({ name }) => name === TestDatabase.statements(objects.database).name)
        .filter(
            ({ attributes }) => attributes["db.collection.name"] === project.table[TABLE].sqlName,
        )
        .map(({ value }) => value);
    expect(reads).toEqual([1]);
});
