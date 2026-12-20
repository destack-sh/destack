import { RelationGraph } from "../query/query.ts";
import { principal, through } from "@destack/access";
import { PackageId } from "@destack/package";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { Scope, ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import {
    type Action,
    defineObject,
    definePackage,
    field,
    type ObjectType,
    shareable,
    tag,
    tagging,
} from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";
import { Hue } from "@destack/style";

/** Tasks, which their writers tag. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** Notes, which their writers tag too. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** What a tag action's call passes to each tagging call: the object, and the tag. */
const Tagged = schema.object({
    parent: schema.object({ packageId: PackageId, type: schema.string(), id: schema.string() }),
    tag: ObjectReference.extend({ id: schema.identifier("tag") }),
});

/** Tasks and notes, with this package's own tags beside them, as this test module belongs to it. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, note],
});

test("tag and filter objects", async () => {
    // serve alice's space, with a Q4 tag and a Health tag
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const spaceId = objects.scope;
    const q4 = await work.tag.create({ scope: spaceId, name: "Q4" });
    const health = await work.tag.create({ scope: spaceId, name: "Health" });

    // tag two tasks and a note
    const post = await work.task.create({ scope: spaceId, title: "Post" });
    const run = await work.task.create({ scope: spaceId, title: "Run" });
    const brief = await work.note.create({ scope: spaceId, title: "Brief" });
    const put = (object: ObjectType, id: string, tagId: string) =>
        work.tagging.create({
            scope: spaceId,
            parent: { packageId: object.policy.definition.packageId, type: object.name, id },
            tag: tag.reference(spaceId, tag.identifier(tagId)),
        });
    await put(task, post.id, q4.id);
    await put(task, run.id, health.id);
    await put(note, brief.id, q4.id);

    // read the tasks with their tags, then the tasks and taggings with a tag
    const listed = await work.task.findMany({
        scope: spaceId,
        with: { taggings: { with: { tag: true } } },
    });
    const [has] = present(
        task.filters({}, new RelationGraph([])).find(({ input }) => input.name === "taggings"),
        "the filter by tag",
    ).comparisons;
    const api = objects.as(users.alice).procedures(workPackage);
    const { items: either } = await api.task.list({
        scope: spaceId,
        where: { taggings: present(has?.write([q4.id, health.id]), "the condition") },
    });
    const tagged = await work.task.findMany({
        scope: spaceId,
        where: { taggings: { tag: { id: q4.id } } },
    });
    const on = await work.tagging.findMany({ scope: spaceId, where: { tag: { id: q4.id } } });

    // take Q4 off the post again, by the post and the tag alone
    await work.tagging.untag({
        scope: spaceId,
        parent: { packageId: task.policy.definition.packageId, type: task.name, id: post.id },
        tag: tag.reference(spaceId, q4.id),
    });
    const untagged = await work.task.findMany({
        scope: spaceId,
        where: { taggings: { tag: { id: q4.id } } },
    });
    const tagsOf = (id: string) =>
        schema
            .array(schema.looseObject({ tag: schema.looseObject({ name: schema.string() }) }))
            .parse(listed.find((item) => item["id"] === id)?.["taggings"])
            .map((each) => each.tag.name);

    expect({
        tags: [tagsOf(post.id), tagsOf(run.id)],
        tagged: [either, tagged, untagged].map((listing) =>
            listing.map((item) => item.title).toSorted(),
        ),
        on: on
            .map((item) => [item.parent.type, item.parent.id])
            .toSorted((left, right) => String(left[0]).localeCompare(String(right[0]))),
    }).toEqual({
        tags: [["Q4"], ["Health"]],
        tagged: [["Post", "Run"], ["Post"], []],
        on: [
            ["note", brief.id],
            ["task", post.id],
        ],
    });
});

test("offer tag actions", async () => {
    // serve alice's space with two tasks and a Health tag
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const spaceId = objects.scope;
    const health = await work.tag.create({ scope: spaceId, name: "Health" });
    const post = await work.task.create({ scope: spaceId, title: "Post" });
    const run = await work.task.create({ scope: spaceId, title: "Run" });

    // read the tag actions the selected tasks offer, and the calls each makes on them
    const moment = { now: objects.environment.clock.now(), timeZone: "UTC" };
    const offered = task.actions([post, run], [], {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment,
    });
    const actionOf = (name: string) =>
        present(
            offered.find((each) => each.name === name),
            `the action '${name}'`,
        );
    const context = {
        subject: principal.user.reference(Scope.universe.id, users.alice),
        scope: spaceId,
        installation: undefined,
        moment,
    };
    const values = {
        tasks: [post, run].map((each) => task.reference(spaceId, each.id)),
        tag: tag.reference(spaceId, health.id),
    };
    const inputs = async (action: Action) =>
        (
            await present(action.call, "the action's call").calls(
                { values },
                { context, typeOf: () => task, read: async () => [] },
            )
        ).map((invocation) => Tagged.parse(invocation.input));
    const healthy = async () =>
        (
            await work.task.findMany({
                scope: spaceId,
                where: { taggings: { tag: { id: health.id } } },
            })
        ).map((item) => item.title);

    // add Health to both twice, then remove it from both
    const add = actionOf("task.tagging.create");
    const remove = actionOf("task.tagging.untag");
    for (const input of [...(await inputs(add)), ...(await inputs(add))]) {
        await work.tagging.create({ scope: spaceId, ...input });
    }
    const added = await healthy();
    const taggings = await work.tagging.findMany({ scope: spaceId });

    // remove Health from both by picking one of its taggings, which the removal reads the tag of
    const picked = present(taggings[0], "a tagging of Health");
    const removals = await present(remove.call, "the removal's call").calls(
        { values: { tasks: values.tasks, tagging: tagging.reference(spaceId, picked.id) } },
        { context, typeOf: () => tagging, read: async () => [picked] },
    );
    for (const removal of removals) {
        await work.tagging.untag({ scope: spaceId, ...Tagged.parse(removal.input) });
    }

    // expect the removal to pick a tagging under the tasks
    expect({
        titles: [add.title, remove.title],
        asked: remove.inputs.map(({ name, type }) => [
            name,
            type.kind === "object" ? type.under : undefined,
        ]),
        added,
        taggings: taggings.length,
        removed: await healthy(),
    }).toEqual({
        titles: [t.context("action")`Add tag`, t.context("action")`Remove tag`],
        asked: [
            ["tasks", undefined],
            ["tagging", "parent"],
        ],
        added: ["Post", "Run"],
        taggings: 2,
        removed: [],
    });
});

test("build the action adding tags", () => {
    // tag a type whose writers tag it
    const tagged = defineObject(
        {
            name: "issue",
            plural: "issues",
            title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
            scope: [principal.space],
            fields: { title: field.string(schema.string().min(1)) },
            access: {
                permissions: { read: through("scope", "read"), write: through("scope", "write") },
            },
            attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        },
        (method) => ({ create: method.create() }),
    );

    // expect the creation of a tagging under the selected issues, and none of a task
    expect({
        action: tagging.action("create", tagged).name,
        attachers: tagged.attachers().map((action) => action.name),
    }).toEqual({
        action: "issue.tagging.create",
        attachers: ["issue.tagging.create", "issue.tagging.untag"],
    });
    expect(() => task.action("create", tagged)).toThrow(
        new TypeError("object 'issue' attaches no 'task.create'"),
    );
});

test("store the hue a new tag's id picks", async () => {
    // create a tag without a color and one with a chosen color
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const picked = await work.tag.create({ scope: objects.scope, name: "Q4" });
    const chosen = await work.tag.create({ scope: objects.scope, name: "Health", color: "red" });

    // expect the hue its id picks stored, and the chosen color kept
    expect([picked.color, chosen.color]).toEqual([Hue.of(picked.id), "red"]);
});
