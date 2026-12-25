import { principal, Role, through, union } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { eq } from "@destack/db";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, nth, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { testSimulation } from "@destack/test/world";
import { testImageStore } from "@destack/test/scenario";
import { role } from "../../src/access/index.ts";
import { FractionalIndex } from "../../src/field/fractional-index.ts";
import {
    defineObject,
    definePackage,
    field,
    Layout,
    orderable,
    presentable,
    searchable,
    shareable,
} from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { testIdentity, TestCaller, TestObjectStore } from "../../src/test/index.ts";
import { users } from "./user.ts";

/** The package of the backlog, as an app of its own. */
const BACKLOG = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-000000000910",
    name: "@example/backlog",
    version: "2026.12.0",
});

/** The space of the backlog. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000911"),
);

/** The app the member calls through. */
const APP = principal.installation.reference(
    SPACE.id,
    schema.identifier("installation").parse("installation-01996ab0-0000-7000-8000-000000000912"),
);

/** The rows one statement inserts, so 20 columns stay below SQLite's 32,766 variables. */
const INSERTED_ROWS = 1000;

/** The number of projects, so each has 2,500 of 100,000 tasks. */
const PROJECTS = 40;

/** The states a task moves through. */
const STATES = ["backlog", "todo", "started", "done"] as const;

/** The store's database in the world's image. */
const MOUNT = "backlog";

/** A project, readable by the space unless it is limited to the people listed on it. */
export const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`Project`,
        scope: [principal.space],
        fields: { name: field.string().labeled(t.context("label")`name`) },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
    { package: BACKLOG },
);

/** A task, readable through its space or its project. */
export const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`Task`,
        scope: [principal.space],
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            status: field.enum(STATES).labeled(t.context("label")`status`),
            project: field
                .reference(project, { delete: "keep" })
                .local()
                .optional()
                .labeled(t.context("label")`project`),
        },
        access: {
            permissions: {
                read: union(through("scope", "read"), through("project", "read")),
                write: union(through("scope", "write"), through("project", "write")),
            },
        },
        traits: [
            orderable(),
            searchable({ text: ["title"] }),
            presentable({
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t`All`,
                        display: { kind: "list" },
                        groupBy: ["status"],
                        fields: ["project"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        delete: method.delete({ permission: "write" }),
    }),
    { package: BACKLOG },
);

/** The package of the backlog's projects and tasks. */
export const backlogPackage = definePackage(
    { ...testIdentity, objects: [project, task] },
    { package: BACKLOG },
);

/**
 * Open a space with tasks in projects, of which every fourth is limited.
 *
 * Alice owns the space, and carol edits it and is listed on the first limited project.
 */
export async function openBacklog(count: number) {
    // write the tasks once per run, then copy their database
    const images = await testImageStore();
    const image = await images.image(`@destack/object/backlog/${count}`, async (directory) => {
        await using simulation = testSimulation();
        await using objects = await openStore(simulation);
        await write(objects, count);

        return await simulation.image(directory);
    });

    return await openStore(testSimulation({ image }));
}

/** Call the backlog as carol through its app. */
export function throughApp(objects: TestObjectStore) {
    return new TestCaller(objects, users.carol, false, [APP]).client(backlogPackage);
}

/** Serve the backlog in a world. */
function openStore(simulation: ReturnType<typeof testSimulation>): Promise<TestObjectStore> {
    return TestObjectStore.open({
        simulation,
        mount: MOUNT,
        packages: [objectPackage, backlogPackage],
        scope: SPACE,
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
}

/** Write the people, projects and tasks of the backlog. */
async function write(objects: TestObjectStore, count: number): Promise<void> {
    // let carol edit the space, and call through the app
    const { environment, scope } = objects;
    const access = new TestAccess(objects.database, environment);
    const carol = principal.user.reference(Scope.universe.id, users.carol);
    await access.relate({
        id: Identifier.create("relationship", environment),
        object: SPACE,
        role: Role.EDITOR.id,
        subject: carol,
        createdAt: 0,
        expiresAt: null,
    });
    await access.replicateGrant(
        carol,
        APP,
        [project, task].flatMap((type) =>
            (["read", "write"] as const).map((name) => ({
                permission: type.permission(name),
                scope,
            })),
        ),
    );
    await access.approve(APP);

    // create the projects, every fourth limited
    const alice = objects.as(users.alice);
    const projects: Identifier<"project">[] = [];
    for (let index = 0; index < PROJECTS; index += 1) {
        const created = await alice.client(backlogPackage).project.create({
            scope,
            name: `Project ${index + 1}`,
            inheritance: index % 4 === 0 ? "limit" : "inherit",
        });
        projects.push(created.id);
    }
    await alice.client(objectPackage).relationship.create({
        object: project.reference(scope, nth(projects, 0)),
        role: role.reference(scope, Role.EDITOR.id),
        subject: carol,
    });

    // create one task, then insert the others as copies of its row
    const { id } = await alice.client(backlogPackage).task.create({
        scope,
        title: "Task",
        status: "backlog",
    });
    const [created] = await objects.database.select().from(task.table).where(eq(task.table.id, id));
    const row = present(created, "the created task");
    let { position } = row;
    for (let start = 0; start < count; start += INSERTED_ROWS) {
        const rows: (typeof row)[] = [];
        for (let index = start; index < Math.min(start + INSERTED_ROWS, count); index += 1) {
            position = FractionalIndex.between(position, undefined);
            rows.push({
                ...row,
                id: Identifier.create("task", environment),
                title: `Task ${index + 1}`,
                status: nth(STATES, index % STATES.length),
                projectId: nth(projects, Math.floor(index / STATES.length) % PROJECTS),
                position,
            });
        }
        await objects.database.transaction(async (transaction) => {
            await transaction.insert(task.table).values(rows);
        });
    }
    await alice.client(backlogPackage).task.delete({ scope, id });
}
