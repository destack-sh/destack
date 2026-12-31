import { RelationGraph } from "../query/query.ts";
import { Caller, principal, Role, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, schema } from "@destack/schema";
import { Scope, ObjectReference } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    type Action,
    archivable,
    authored,
    comment,
    defineObject,
    definePackage,
    field,
    nested,
    type ObjectType,
    presentable,
    shareable,
    tag,
    tagging,
    trashable,
} from "../index.ts";
import { TaskGroup } from "@destack/environment";
import { DeviceReplica } from "../device/replica.ts";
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
    (method) => ({ create: method.create(), delete: method.delete() }),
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

/** Boxes, which have tags of their own and start private to their owner. */
const box = defineObject(
    {
        name: "box",
        plural: "boxes",
        title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        attachments: [comment.attach({ by: "comment" }), tag.attach({ by: "write" })],
        traits: [authored({ by: "write" }), shareable({ access: "private" })],
    },
    (method) => ({ create: method.create() }),
);

/** Letters in a box, which its writers tag. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: {
            permissions: { read: through("parent", "read"), write: through("parent", "write") },
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [nested({ in: box, add: "write", move: "write" })],
    },
    (method) => ({ create: method.create(), copy: method.copy() }),
);

/** What a tag action's call passes to each tagging call: the object, and the tag. */
const Tagged = schema.object({
    parent: ObjectReference,
    tag: ObjectReference.extend({ id: schema.identifier("tag") }),
});

/** Tasks and notes, with this package's own tags beside them, as this test module belongs to it. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, note, box, letter],
});

test("tag an object as it is created", async () => {
    // serve alice's space with two tags
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const spaceId = objects.scope;
    const q4 = await work.tag.create({ scope: spaceId, name: "Q4" });
    const health = await work.tag.create({ scope: spaceId, name: "Health" });

    // create a task with both, one given twice, then one with a tag that does not exist
    const post = await work.task.create({
        scope: spaceId,
        title: "Post",
        taggings: [{ id: q4.id }, { id: health.id }, { id: q4.id }],
    });
    const refused = await work.task
        .create({
            scope: spaceId,
            title: "Run",
            taggings: [{ id: "tag-01996ab0-0000-7000-8000-000000000009" }],
        })
        .then(
            () => undefined,
            (error: unknown) => (error instanceof Error ? error.message : undefined),
        );

    // read every task with its tags, the refused one left out whole
    const listed = await work.task.findMany({
        scope: spaceId,
        with: { taggings: { with: { tag: true } } },
    });
    const tags = listed.map(({ id, taggings }) => [
        id,
        taggings.map((each) => each.tag?.name).toSorted(),
    ]);
    expect([tags, refused]).toEqual([
        [[post.id, ["Health", "Q4"]]],
        "cannot change the record: the change would leave a reference to a missing record",
    ]);
});

test("undo a creation with its tags from a device", async () => {
    // serve alice's space with a tag to her device
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        scope: principal.space.reference(
            Scope.universe.id,
            "space-01996ab0-0000-7000-8000-000000000301",
        ),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { environment, scope } = objects;
    const work = objects.as(users.alice).client(workPackage);
    const urgent = await work.tag.create({ scope, name: "Urgent" });
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    const storage = await TestDatabase.create([], { environment, dialect: "sqlite" });
    onTestFinished(() => storage.close());
    const types = { task, tag, tagging };
    await DeviceReplica.migrate(storage.database, scope, types);
    const device = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: types,
        scope,
        caller,
        remote: objects.store.asRemote(Caller.of(caller)),
    });
    const running = new TaskGroup();
    running.run((signal) => device.$run(signal));
    onTestFinished(async () => {
        await running.close();
        await device.$close();
    });
    for (const object of [task, tag, tagging]) {
        await device.$collection(object).findMany().subscribe().ready;
    }

    // create a tagged task on the device, reading the space after it and after its undo
    const counts = async () => [
        (await work.task.findMany({ scope })).length,
        (await work.tagging.findMany({ scope })).length,
    ];
    await device.task.create({ title: "Post", taggings: [{ id: urgent.id }] });
    const created = await counts();
    await device.$undoStack.undo();

    expect([created, await counts()]).toEqual([
        [1, 1],
        [0, 0],
    ]);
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
    const create = tagging.action("create", tagged);
    const input = present(
        create.inputs.find(({ name }) => name === "tag"),
        "the tag's input",
    );
    expect({
        action: create.name,
        isPairing: create.call?.isPairing(input),
        attachers: tagged.attachers().map((action) => action.name),
    }).toEqual({
        action: "issue.tagging.create",
        isPairing: true,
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

test("refuse a tag of another box", async () => {
    // serve alice's space, which bob views, with two boxes
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    await new TestAccess(objects.database, objects.environment).relate({
        id: Identifier.create("relationship", objects.environment),
        object: principal.space.reference(Scope.universe.id, scope),
        role: Role.VIEWER.id,
        subject: principal.user.reference(Scope.universe.id, users.bob),
        createdAt: 0,
        expiresAt: null,
    });
    const work = objects.as(users.alice).client(workPackage);
    const home = await work.box.create({ scope, title: "Home" });
    const team = await work.box.create({ scope, title: "Team" });

    // name a tag alike in the space and in each box, then again in one
    const name = "Invoices";
    const parent = box.reference(scope, home.id);
    const shared = await work.tag.create({ scope, name });
    const own = await work.tag.create({ scope, name, parent });
    const other = await work.tag.create({ scope, name, parent: box.reference(scope, team.id) });
    const again = await refusal(work.tag.create({ scope, name, parent }));

    // put each on a letter of the first box
    const post = await work.letter.create({ scope, title: "Post", parent: { id: home.id } });
    const put = (id: typeof own.id) =>
        refusal(
            work.tagging.create({
                scope,
                parent: letter.reference(scope, post.id),
                tag: tag.reference(scope, id),
            }),
        );
    const added = [await put(shared.id), await put(own.id), await put(other.id)];
    const bob = objects.as(users.bob).client(workPackage);
    const viewed = await bob.tag.findMany({ scope });

    // move the letter to a box that bob reads, copy it there, and count the tags with a name for each
    const open = await work.box.create({ scope, title: "Open", access: "open" });
    await work.letter.move({ scope, id: post.id, parent: { id: open.id } });
    await work.letter.copy({ scope, id: post.id });
    const count = async (client: typeof work) =>
        (await client.tagging.findMany({ scope, with: { tag: true } })).filter((each) =>
            Object.hasOwn(each.tag ?? {}, "name"),
        ).length;
    const named = { alice: await count(work), bob: await count(bob) };

    // expect the other box's tag refused, and bob to read the space's tag alone
    expect({ again, added, viewed: viewed.map(({ id }) => id), named }).toEqual({
        again: [
            "CONFLICT",
            "OBJECT_EXISTS",
            "'tag' with the same 'scope, parent, and name' already exists",
        ],
        added: [
            "done",
            "done",
            [
                "BAD_REQUEST",
                "INPUT_INVALID",
                "invalid input: tag: belongs to an object that this one is not in",
            ],
        ],
        viewed: [shared.id],
        named: { alice: 4, bob: 2 },
    });
});

test("count the tags of listed objects", async () => {
    // serve notes without phases, beside cards with a trash and an archive
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: [principal.space],
            fields: { title: field.string().labeled(t.context("label")`title`) },
            attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
            traits: [
                shareable({}),
                presentable({ title: "title" }),
                archivable({ by: "write" }),
                trashable({ by: "write", purge: "write", retain: "record" }),
            ],
        },
        (method) => ({ create: method.create() }),
    );
    const cards = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), note, card],
    });
    await using objects = await TestObjectStore.open({
        packages: [cards],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(cards);
    const { scope } = objects;

    // tag a note and four cards, then archive one card and trash another
    const press = await client.tag.create({ scope, name: "Press" });
    const taggings = [{ id: press.id }];
    await client.note.create({ scope, title: "Plan", taggings });
    const made = [];
    for (const title of ["One", "Two", "Three", "Four"]) {
        made.push(await client.card.create({ scope, title, taggings }));
    }
    const [archived, trashed] = made;
    await client.card.archive({ scope, id: present(archived, "a card").id });
    await client.card.delete({ scope, id: present(trashed, "a card").id });

    // count them by type as each type's list shows them
    const groups = await client.tagging.aggregate({
        scope,
        where: { OR: [note.asParent, card.asParent] },
        groupBy: ["tag", "parentType"],
        values: { count: { function: "count" } },
    });
    const counts = groups.map(({ group, values }) => [
        ObjectReference.parse(group.tag).id,
        group.parentType,
        values.count,
    ]);
    expect(new Set(counts)).toEqual(
        new Set([
            [press.id, "note", 1],
            [press.id, "card", 2],
        ]),
    );
});
