import { principal } from "@destack/access";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { archivable, defineObject, definePackage, field, nested, shareable } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { space } from "../test/space.ts";
import { users } from "../../tests/fixture/user.ts";
import { argument, plural, t } from "@destack/locale";

/** A project, archived out of lists once finished. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        fields: {
            name: field.string(schema.string().min(1)),
            stage: field.enum(["planned", "done"]).default("planned"),
        },
        traits: [archivable({ by: "manage" }), shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["name"] }),
        finish: method.updateMany({ permission: "manage", fields: ["stage"], match: ["stage"] }),
        delete: method.delete({ permission: "manage" }),
    }),
);

/** A task of a project, without an archive of its own. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: { title: field.string(schema.string().min(1)) },
        traits: [nested({ in: project, delete: "cascade", add: "manage" }), shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** Projects and their tasks. */
const projectsPackage = definePackage({
    ...testIdentity,
    objects: [project, task],
});

test("archive and unarchive a project", async () => {
    // serve alice's two projects
    await using objects = await TestObjectStore.open({
        packages: [projectsPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000310"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(projectsPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const launch = await client.project.create({ ...request(), name: "Launch" });
    await client.project.create({ ...request(), name: "Billing" });
    const names = async (archived: "exclude" | "include" | "only") =>
        (await client.project.findMany({ scope: spaceId, archived }))
            .map((item) => item.name)
            .toSorted((left, right) => left.localeCompare(right));

    // archive the launch, then try to rename it, add to it and archive it again
    const archived = await client.project.archive({ ...request(), id: launch.id });
    const lists = [await names("exclude"), await names("only"), await names("include")];
    const refused = [
        await refusal(client.project.update({ ...request(), id: launch.id, name: "Relaunch" })),
        await refusal(
            client.task.create({ ...request(), parent: { id: launch.id }, title: "Post" }),
        ),
        await refusal(client.project.archive({ ...request(), id: launch.id })),
        await refusal(client.task.findMany({ scope: spaceId, archived: "only" })),
    ];

    // finish every planned project, which leaves the archived one out
    await client.project.finish({ ...request(), where: { stage: "planned" }, stage: "done" });
    const stages = (await client.project.findMany({ scope: spaceId, archived: "include" }))
        .map((item) => [item.name, item.stage] as const)
        .toSorted((left, right) => left[0].localeCompare(right[0]));

    // unarchive it, and rename it again
    const unarchived = await client.project.unarchive({ ...request(), id: launch.id });
    const renamed = await client.project.update({ ...request(), id: launch.id, name: "Relaunch" });

    expect({
        isArchived: archived.archivedAt !== null,
        lists,
        refused,
        stages,
        unarchived: unarchived.archivedAt,
        renamed: renamed.name,
        listed: await names("exclude"),
    }).toEqual({
        isArchived: true,
        lists: [["Billing"], ["Launch"], ["Billing", "Launch"]],
        refused: [
            [
                "PRECONDITION_FAILED",
                "OBJECT_BLOCKED",
                `cannot change project '${launch.id}': archived, so call 'unarchive' first`,
            ],
            [
                "PRECONDITION_FAILED",
                "OBJECT_BLOCKED",
                `cannot add to project '${launch.id}': archived`,
            ],
            [
                "PRECONDITION_FAILED",
                "OBJECT_BLOCKED",
                `cannot change project '${launch.id}': archived, so call 'unarchive' first`,
            ],
            ["BAD_REQUEST", "ARCHIVE_REQUIRED", "archive of object task is required"],
        ],
        stages: [
            ["Billing", "done"],
            ["Launch", "planned"],
        ],
        unarchived: null,
        renamed: "Relaunch",
        listed: ["Billing", "Relaunch"],
    });
});

test("delete an archived parent", async () => {
    // serve a task of an archived project, then delete the archived project with it
    await using objects = await TestObjectStore.open({
        packages: [projectsPackage],
        scope: space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000311"),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(projectsPackage);
    const spaceId = objects.scope;
    const request = () => ({ spaceId });
    const launch = await client.project.create({ ...request(), name: "Launch" });
    const post = await client.task.create({
        ...request(),
        parent: { id: launch.id },
        title: "Post",
    });
    await client.project.archive({ ...request(), id: launch.id });
    const related = await client.task.findMany({ scope: spaceId, with: { parent: true } });
    await client.project.delete({ ...request(), id: launch.id });

    // read the parent included beside the task
    const parent = schema
        .looseObject({ name: schema.string() })
        .parse(related.find((item) => item["id"] === post.id)?.["parent"]);
    expect({
        related: [related.map((item) => item.title), parent.name],
        projects: await objects.database.select().from(project.table),
        tasks: await objects.database.select().from(task.table),
    }).toEqual({
        related: [["Post"], "Launch"],
        projects: [],
        tasks: [],
    });
});
