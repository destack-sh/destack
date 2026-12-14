import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import type { TextSpan } from "../sequence/mark.ts";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import {
    defineObject,
    definePackage,
    field,
    nested,
    numbered,
    shareable,
    tag,
    RICH_TEXT,
    tagging,
    templated,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Tasks with sub-tasks, tags, a description, and the task each one waits on. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            description: field.text(RICH_TEXT),
            waitsOn: field.reference().optional(),
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`Tags` })],
        traits: [
            nested({ in: "self", optional: true, add: "write" }),
            numbered({ defaultKey: "TASK" }),
            templated({ by: "write" }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        copy: method.copy(),
        get: method.get(),
    }),
);

/** The object an embed shows. */
const EMBED = schema.looseObject({ object: schema.object({ id: schema.string() }).loose() });

/** Order rows by their JSON form. */
const byJson = (left: unknown, right: unknown) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right));

/** Tasks, with this package's own tags beside them. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task],
});

test("copy a task with its sub-tasks, tags and text", async () => {
    // serve alice's space with a tagged task, its description, and two sub-tasks waiting on each other
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const q4 = await work.tag.create({ scope, name: "Q4" });
    const description = [{ text: "Ship the beta" }];
    const launch = await work.task.create({ scope, title: "Launch", description });
    const parent = task.parentOf(task, launch.id);
    const draft = await work.task.create({ scope, title: "Draft", parent });
    const embed = { type: "embed", value: { object: task.reference(scope, draft.id), view: null } };
    const review = await work.task.create({
        scope,
        title: "Review",
        parent,
        waitsOn: task.reference(scope, draft.id),
        description: [{ node: { ...embed, depth: 0 } }],
    });
    await work.task.update({ scope, id: draft.id, waitsOn: task.reference(scope, review.id) });
    await work.tagging.create({ scope, parent, tag: tag.reference(scope, q4.id) });

    // copy it under a new title
    const copy = await work.task.copy({ scope, id: launch.id, title: "Launch v2" });

    // read each task's title, parent, the task it waits on and its parent, tags, and text with embeds
    const tasks = await work.task.findMany({ scope });
    const titles = new Map<string, string>(tasks.map((each) => [each.id, each.title]));
    const parents = new Map<string, string | null>(
        tasks.map((each) => [each.id, each.parent?.id ?? null]),
    );
    const place = (id: string) => {
        const above = parents.get(id);

        return [titles.get(id), above === undefined || above === null ? null : titles.get(above)];
    };
    const embeds = (spans: readonly TextSpan[]) =>
        spans.map((span) =>
            "node" in span ? place(EMBED.parse(span.node.value).object.id) : span.text,
        );
    const taggings = await work.tagging.findMany({ scope });
    const read = await Promise.all(
        tasks.map(async (each) => [
            each.title,
            each.parent === null ? null : titles.get(each.parent.id),
            each.waitsOn === null ? null : place(each.waitsOn.id),
            taggings.filter((tagged) => tagged.parent.id === each.id).length,
            embeds((await work.task.get({ scope, id: each.id })).description),
        ]),
    );

    // find the copy's tree beside the source's, its sub-tasks waiting on each other
    expect({
        title: copy.title,
        isNew: copy.id !== launch.id,
        tree: read.toSorted(byJson),
    }).toEqual({
        title: "Launch v2",
        isNew: true,
        tree: [
            ["Draft", "Launch", ["Review", "Launch"], 0, []],
            ["Draft", "Launch v2", ["Review", "Launch v2"], 0, []],
            ["Launch", null, null, 1, ["Ship the beta"]],
            ["Launch v2", null, null, 1, ["Ship the beta"]],
            ["Review", "Launch", ["Draft", "Launch"], 0, [["Draft", "Launch"]]],
            ["Review", "Launch v2", ["Draft", "Launch v2"], 0, [["Draft", "Launch v2"]]],
        ].toSorted(byJson),
    });
});

test("save a task as a template and use it", async () => {
    // serve alice's space with a task and its two sub-tasks
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    const parent = task.parentOf(task, launch.id);
    await work.task.create({ scope, title: "Draft", parent });
    await work.task.create({ scope, title: "Review", parent });

    // save it as a template whose title each use asks for
    const plan = await work.template.save({
        scope,
        object: task.reference(scope, launch.id),
        title: "Launch plan",
        values: { title: { placeholder: "name" } },
    });

    // use it for a second launch
    const launch2 = await work.template.use({ scope, id: plan.id, values: { name: "Launch v2" } });

    // list the tasks people see, numbered in order, and the template's own, unnumbered
    const read = async (templates: "exclude" | "only") => {
        const tasks = await work.task.findMany({ scope, templates, orderBy: { title: "asc" } });

        return tasks.map((each) => [each.title, each.number]);
    };
    expect({
        tasks: await read("exclude"),
        templates: await read("only"),
        launch2: (await work.task.get({ scope, id: launch2.id })).title,
    }).toEqual({
        tasks: [
            ["Draft", 2],
            ["Draft", 5],
            ["Launch", 1],
            ["Launch v2", 4],
            ["Review", 3],
            ["Review", 6],
        ],
        templates: [
            ["Draft", null],
            ["Launch", null],
            ["Review", null],
        ],
        launch2: "Launch v2",
    });
});
