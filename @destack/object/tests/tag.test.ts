import { principal } from "@destack/access";
import { PackageId } from "@destack/package";
import { argument, plural, t } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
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
} from "../src/index.ts";
import objectPackage from "../src/package.ts";
import { TestObjectStore, testIdentity } from "../src/test/index.ts";
import { users } from "./fixture/user.ts";

/** Tasks, which their writers tag. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [tagging.attach({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** Notes, which their writers tag too. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "Note", other: "Notes" })}`,
        scope: [principal.space],
        fields: { title: field.string(schema.string().min(1)) },
        attachments: [tagging.attach({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create("write") }),
);

/** What a tag action's call passes to each tagging call: the object, and the tag. */
const Tagged = schema.object({
    parent: schema.object({ packageId: PackageId, type: schema.string(), id: schema.string() }),
    tagId: schema.string(),
});

/** Tasks and notes, with this package's own tags beside them, as this test module belongs to it. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, note],
});

test("tag objects of two types, then read, filter, find and untag them by tag", async () => {
    // serve alice's space, with a Q4 tag and a Health tag
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const spaceId = objects.scope;
    const request = () => ({ requestId: RequestId.create(objects.environment) });
    const q4 = await work.tag.create({ ...request(), scope: spaceId, name: "Q4" });
    const health = await work.tag.create({ ...request(), scope: spaceId, name: "Health" });

    // tag two tasks and a note
    const post = await work.task.create({ ...request(), scope: spaceId, title: "Post" });
    const run = await work.task.create({ ...request(), scope: spaceId, title: "Run" });
    const brief = await work.note.create({ ...request(), scope: spaceId, title: "Brief" });
    const put = (object: ObjectType, id: string, tagId: string) =>
        work.tagging.create({
            ...request(),
            scope: spaceId,
            parent: { packageId: object.policy.definition.packageId, type: object.name, id },
            tagId,
        });
    await put(task, post.id, q4.id);
    await put(task, run.id, health.id);
    await put(note, brief.id, q4.id);

    // read the tasks with their tags, then the tasks and taggings with a tag
    const listed = await work.task.list({
        scope: spaceId,
        with: { taggings: { with: { tag: true } } },
    });
    const [has] = present(
        task.filters().find(({ input }) => input.name === "taggings"),
        "the filter by tag",
    ).comparisons;
    const either = await work.task.list({
        scope: spaceId,
        where: { taggings: present(has?.write([q4.id, health.id]), "the condition") },
    });
    const tagged = await work.task.list({ scope: spaceId, where: { taggings: { tagId: q4.id } } });
    const on = await work.tagging.list({ scope: spaceId, where: { tagId: q4.id } });

    // take Q4 off the post again, by the post and the tag alone
    await work.tagging.untag({
        ...request(),
        scope: spaceId,
        parent: { packageId: task.policy.definition.packageId, type: task.name, id: post.id },
        tagId: q4.id,
    });
    const untagged = await work.task.list({
        scope: spaceId,
        where: { taggings: { tagId: q4.id } },
    });
    const tagsOf = (id: string) =>
        schema
            .array(schema.looseObject({ tag: schema.looseObject({ name: schema.string() }) }))
            .parse(listed.included?.["taggings"]?.[id])
            .map((each) => each.tag.name);

    expect({
        tags: [tagsOf(post.id), tagsOf(run.id)],
        tagged: [either, tagged, untagged].map((listing) =>
            listing.items.map((item) => item.title).toSorted(),
        ),
        on: on.items
            .map((item) => [item.parentType, item.parentId])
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

test("offer adding and removing a tag on selected objects, adding it once however often", async () => {
    // serve alice's space with two tasks and a Health tag
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const spaceId = objects.scope;
    const request = () => ({ requestId: RequestId.create(objects.environment) });
    const health = await work.tag.create({ ...request(), scope: spaceId, name: "Health" });
    const post = await work.task.create({ ...request(), scope: spaceId, title: "Post" });
    const run = await work.task.create({ ...request(), scope: spaceId, title: "Run" });

    // read the tag actions the selected tasks offer, and the calls each makes on them
    const moment = { now: objects.environment.clock.now(), timeZone: "UTC" };
    const offered = task.actions([post, run], [], moment);
    const actionOf = (name: string) =>
        present(
            offered.find((each) => each.name === name),
            `the action '${name}'`,
        );
    const context = {
        subject: principal.user.reference(Scope.universe.id, users.alice),
        scope: spaceId,
        moment,
        places: [],
    };
    const values = {
        tasks: [post, run].map((each) => task.reference(spaceId, each.id)),
        tagId: tag.reference(spaceId, health.id),
    };
    const inputs = async (action: Action) =>
        (
            await present(action.call, "the action's call").invocations(
                { values },
                { context, read: async () => [] },
            )
        ).map((invocation) => Tagged.parse(invocation.input));
    const healthy = async () =>
        (
            await work.task.list({ scope: spaceId, where: { taggings: { tagId: health.id } } })
        ).items.map((item) => item.title);

    // add Health to both twice, then remove it from both
    const add = actionOf("tagging.create");
    const remove = actionOf("tagging.untag");
    for (const input of [...(await inputs(add)), ...(await inputs(add))]) {
        await work.tagging.create({ ...request(), scope: spaceId, ...input });
    }
    const added = await healthy();
    const taggings = await work.tagging.list({ scope: spaceId });
    for (const input of await inputs(remove)) {
        await work.tagging.untag({ ...request(), scope: spaceId, ...input });
    }

    expect({
        titles: [add.title, remove.title],
        added,
        taggings: taggings.items.length,
        removed: await healthy(),
    }).toEqual({
        titles: [t.context("action")`Add tag`, t.context("action")`Remove tag`],
        added: ["Post", "Run"],
        taggings: 2,
        removed: [],
    });
});

test("group objects by their tags, each under every tag it has, the untagged first", async () => {
    // serve alice's space with a Q4 and a Health tag, and three tasks with none, one and both
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const request = () => ({ requestId: RequestId.create(objects.environment), scope });
    const q4 = await work.tag.create({ ...request(), name: "Q4" });
    const health = await work.tag.create({ ...request(), name: "Health" });
    await work.task.create({ ...request(), title: "Read" });
    const run = await work.task.create({ ...request(), title: "Run" });
    const post = await work.task.create({ ...request(), title: "Post" });
    const put = (id: string, tagId: string) =>
        work.tagging.create({
            ...request(),
            parent: { packageId: task.policy.definition.packageId, type: task.name, id },
            tagId,
        });
    await put(run.id, health.id);
    await put(post.id, q4.id);
    await put(post.id, health.id);

    // read the tasks with their taggings, and group them by tag in the tags' order
    const listed = await work.task.list({ scope, with: { taggings: true } });
    const rows = listed.items.map((item) => ({
        ...item,
        taggings: listed.included?.["taggings"]?.[item.id] ?? [],
    }));
    const view = {
        name: "by-tag",
        title: t`By tag`,
        layout: { kind: "list" as const },
        groupBy: "taggings",
    };
    const groups = task.groups(view, rows, [q4.id, health.id]);

    expect(
        groups.map((group) => [group.value, group.rows.map((row) => row.title).toSorted()]),
    ).toEqual([
        [null, ["Read"]],
        [q4.id, ["Post"]],
        [health.id, ["Post", "Run"]],
    ]);
});
