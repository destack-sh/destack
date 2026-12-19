import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field, nested } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** The access of every type here: the space's readers read, its writers write. */
const access = {
    permissions: { read: through("scope", "read"), write: through("scope", "write") },
};

/** Projects. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: [principal.space],
        fields: { name: field.string(schema.string().min(1)) },
        access,
    },
    (method) => ({ create: method.create() }),
);

/** Milestones, each in a project. */
const milestone = defineObject(
    {
        name: "milestone",
        plural: "milestones",
        title: t`${plural(argument("count"), { one: "milestone", other: "milestones" })}`,
        scope: [principal.space],
        fields: {
            name: field.string(schema.string().min(1)),
            project: field.reference(project, { delete: "keep" }).local(),
        },
        access,
    },
    (method) => ({ create: method.create() }),
);

/** Tasks, whose milestone is one of their project's. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            project: field.reference(project, { delete: "keep" }).local().optional(),
            milestone: field
                .reference(milestone, { delete: "keep", within: "project" })
                .local()
                .optional(),
        },
        access,
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** Projects, their milestones, and tasks. */
const work = definePackage({ ...testIdentity, objects: [project, milestone, task] });

test("keep a task's milestone in its project", async () => {
    // serve alice's space, with a launch and a migration, each with a milestone
    await using objects = await TestObjectStore.open({
        packages: [work],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(work);
    const scope = objects.scope;
    const launch = await client.project.create({ scope, name: "Launch" });
    const migration = await client.project.create({ scope, name: "Migration" });
    const beta = await client.milestone.create({ scope, name: "Beta", project: { id: launch.id } });
    const cutover = await client.milestone.create({
        scope,
        name: "Cutover",
        project: { id: migration.id },
    });

    // refuse a task in the launch at the migration's milestone
    const refused = await refusal(
        client.task.create({
            scope,
            title: "Notes",
            project: { id: launch.id },
            milestone: { id: cutover.id },
        }),
    );

    // clear a task's milestone once the task moves to another project, keeping one that stays
    const notes = await client.task.create({
        scope,
        title: "Notes",
        project: { id: launch.id },
        milestone: { id: beta.id },
    });
    const renamed = await client.task.update({
        scope,
        id: notes.id,
        revision: notes.revision,
        title: "Release notes",
    });
    const moved = await client.task.update({
        scope,
        id: notes.id,
        revision: renamed.revision,
        project: { id: migration.id },
    });
    expect({ refused, renamed: renamed.milestone?.id, moved: moved.milestone }).toEqual({
        refused: [
            "BAD_REQUEST",
            "REFERENCE_INVALID",
            `milestone '${cutover.id}' is invalid: it is in project '${migration.id}', not '${launch.id}'`,
        ],
        renamed: beta.id,
        moved: null,
    });
});

test("refuse a milestone held within a field its target lacks", () => {
    // hold a reference within a field the milestone has no reference under
    const loose = defineObject(
        {
            name: "issue",
            plural: "issues",
            title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
            scope: [principal.space],
            fields: {
                project: field.reference(project, { delete: "keep" }).local().optional(),
                milestone: field.reference(milestone, { delete: "keep", within: "team" }).local(),
            },
            access,
        },
        (method) => ({ create: method.create() }),
    );

    // refuse it once read
    expect(() => loose.withinFields).toThrow(
        new TypeError(
            "reference 'milestone' of 'issue' is invalid: 'issue' and its target must both reference one type as 'team'",
        ),
    );
});

test("keep a card's stage in its project, as stages nest in projects", async () => {
    // nest stages in projects
    const stage = defineObject(
        {
            name: "stage",
            plural: "stages",
            title: t`${plural(argument("count"), { one: "stage", other: "stages" })}`,
            scope: [principal.space],
            fields: { name: field.string(schema.string().min(1)) },
            traits: [nested({ in: project, add: "write" })],
            access,
        },
        (method) => ({ create: method.create() }),
    );

    // keep a card's stage in the card's project
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: [principal.space],
            fields: {
                title: field.string(schema.string().min(1)),
                project: field.reference(project, { delete: "keep" }).local().optional(),
                stage: field
                    .reference(stage, { delete: "keep", within: "project" })
                    .local()
                    .optional(),
            },
            access,
        },
        (method) => ({ create: method.create() }),
    );
    const board = definePackage({ ...testIdentity, objects: [project, stage, card] });

    // serve alice's space, with a stage in each of two projects
    await using objects = await TestObjectStore.open({
        packages: [board],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(board);
    const scope = objects.scope;
    const launch = await client.project.create({ scope, name: "Launch" });
    const migration = await client.project.create({ scope, name: "Migration" });
    const beta = await client.stage.create({ scope, name: "Beta", parent: { id: launch.id } });
    const cutover = await client.stage.create({
        scope,
        name: "Cutover",
        parent: { id: migration.id },
    });

    // take the launch's stage, and refuse the migration's
    const kept = await client.card.create({
        scope,
        title: "Notes",
        project: { id: launch.id },
        stage: { id: beta.id },
    });
    const refused = await refusal(
        client.card.create({
            scope,
            title: "Notes",
            project: { id: launch.id },
            stage: { id: cutover.id },
        }),
    );
    expect({ kept: kept.stage?.id, refused }).toEqual({
        kept: beta.id,
        refused: [
            "BAD_REQUEST",
            "REFERENCE_INVALID",
            `stage '${cutover.id}' is invalid: it is in project '${migration.id}', not '${launch.id}'`,
        ],
    });
});
