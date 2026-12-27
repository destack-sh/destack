import { principal, relation, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { type JsonObject, PlainDate, present, schema, TimeZone } from "@destack/schema";
import type { TextSpan } from "../sequence/mark.ts";
import { RequestId, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import {
    creating,
    defineObject,
    definePackage,
    field,
    nested,
    numbered,
    orderable,
    Place,
    shareable,
    tag,
    RICH_TEXT,
    searchable,
    tagging,
    template,
    templated,
    tracked,
    trashable,
} from "../index.ts";
import { ActionCall } from "../declare/call.ts";
import { RelationGraph } from "../query/query.ts";
import objectPackage from "../package.ts";
import { settleControl, TestObjectStore, testIdentity } from "../test/index.ts";
import { userContext, users } from "../../tests/fixture/user.ts";

/** Tasks with sub-tasks, tags, a description, and the task each one waits on. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: [principal.space],
        fields: {
            title: field.string(schema.string().min(1)),
            description: field.text(RICH_TEXT),
            waitsOn: field.reference().optional(),
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [
            nested({ in: "self", optional: true, add: "write" }),
            orderable(),
            numbered({ defaultKey: "TASK" }),
            templated({ by: "write" }),
            shareable({}),
            searchable({ text: ["title"] }),
        ],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        copy: method.copy(),
        get: method.get(),
    }),
);

/** Boards with cards in their history. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        traits: [
            shareable({}),
            tracked({ by: "write", contents: ["cards"] }),
            templated({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create(), copy: method.copy() }),
);

/** Cards on a board, stacked under another card or at the top. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: [principal.space],
        fields: {
            board: field.reference(board, { delete: "cascade" }).local().inverse("cards"),
            label: field.string(),
        },
        access: {
            permissions: { read: through("board", "read"), write: through("board", "write") },
        },
        traits: [
            nested({ in: "self", optional: true, add: "write" }),
            orderable({ within: ["board", "parent"] }),
            templated({ by: "write" }),
        ],
    },
    (method) => ({ create: method.create(), copy: method.copy() }),
);

/** The object an embed shows. */
const EMBED = schema.looseObject({ object: schema.object({ id: schema.string() }).loose() });

/** A day in milliseconds. */
const DAY = 86_400_000;

/** Order rows by their JSON form. */
const byJson = (left: unknown, right: unknown) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right));

/** Tasks, with this package's own tags beside them. */
const workPackage = definePackage({
    ...testIdentity,
    objects: [...Object.values(objectPackage.objects), task, board, card],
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
    const embed = {
        type: "embed",
        value: {
            object: task.reference(scope, draft.id),
            layout: null,
            width: null,
            align: "start",
        },
    };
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

test("save a task as a template and create from it", async () => {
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

    // save it as a template whose uses wait on the person creating them
    const plan = await work.task.saveTemplate({
        scope,
        id: launch.id,
        title: "Launch plan",
        values: { waitsOn: { placeholder: "me" } },
    });

    // create a second launch from it, under a title of its own
    const launch2 = await work.task.create({ scope, template: plan, title: "Launch v2" });

    // list the numbered tasks and the template root, titled as the template
    const read = async (templates: "exclude" | "only") => {
        const tasks = await work.task.findMany({ scope, templates, orderBy: { title: "asc" } });

        return tasks.map((each) => [each.title, each.number]);
    };
    expect({
        tasks: await read("exclude"),
        templates: await read("only"),
        launch2: await work.task
            .get({ scope, id: launch2.id })
            .then(({ title, waitsOn }) => ({ title, waitsOn })),
    }).toEqual({
        tasks: [
            ["Draft", 2],
            ["Draft", 5],
            ["Launch", 1],
            ["Launch v2", 4],
            ["Review", 3],
            ["Review", 6],
        ],
        templates: [["Launch plan", null]],
        launch2: {
            title: "Launch v2",
            waitsOn: principal.user.reference(Scope.universe.id, users.alice),
        },
    });
});

test("undo saving and repeating a task as a template", async () => {
    // serve alice's space with a task
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment, scope } = objects;
    const work = objects.as(users.alice).client(workPackage);
    const alice = userContext(users.alice, scope, { environment }).access();
    const { id } = await work.task.create({ scope, title: "Launch" });

    // save it as a template and repeat it, undoing each by its request
    const timing = { timing: "cron", cron: "0 9 * * 1", timezone: TimeZone.utc } as const;
    const calls = [
        task.call("saveTemplate", { scope, id, title: "Plan" }),
        task.call("repeat", { scope, id, title: "Weekly", timing }),
    ];
    const titles = async () => (await work.template.findMany({ scope })).map(({ title }) => title);
    const seen: string[][] = [];
    for (const call of calls) {
        const request = RequestId.create(environment);
        await store.mutate(alice, { id: request, calls: [call] });
        seen.push(await titles());
        const undo = task.record("undo", { id, request }, scope);
        await store.mutate(alice, { id: RequestId.create(environment), calls: [undo] });
        seen.push(await titles());
    }

    expect(seen).toEqual([["Plan"], [], ["Weekly"], []]);
});

test("fill a creation from the text, its place, the template, then the defaults", async () => {
    // serve notes with a template that sets every field but the last
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: [principal.space],
            fields: {
                title: field.string().default("default"),
                stage: field.string().default("default"),
                body: field.string().default("default"),
                color: field.string().default("default"),
            },
            traits: [shareable({}), templated({ by: "write" })],
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    );
    const notePackage = definePackage({ ...testIdentity, objects: [note, template] });
    await using objects = await TestObjectStore.open({
        packages: [notePackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { note: notes } = objects.as(users.alice).client(notePackage);
    const scope = objects.scope;
    const text = "template";
    const source = await notes.create({ scope, title: text, stage: text, body: text });
    const plan = await notes.saveTemplate({ scope, id: source.id, title: text });

    // resolve its creation under a typed title, in a group that sets the title and the stage
    const call = present(note.action("create").call, "the creation's call");
    const place = new Place().with(creating(note), () => ({ title: "place", stage: "place" }));
    const input = (given: JsonObject) => call.resolve([place], given).values;
    const typed = await notes.create({ scope, ...input({ title: "typed", template: plan }) });
    const placed = await notes.create({ scope, ...input({ template: plan }) });
    const plain = await notes.create({ scope, ...input({ title: "typed" }) });

    const rows = [typed, placed, plain].map(({ title, stage, body, color }) => [
        title,
        stage,
        body,
        color,
    ]);
    expect({ title: call.title, rows }).toEqual({
        title: "title",
        rows: [
            ["typed", "place", "template", "default"],
            ["place", "place", "template", "default"],
            ["typed", "place", "default", "default"],
        ],
    });
});

test("list a trashed template in the trash alone", async () => {
    // serve notes with a trash and templates
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: [principal.space],
            fields: { title: field.string() },
            traits: [
                shareable({}),
                templated({ by: "write" }),
                trashable({ within: { days: 30 }, by: "write" }),
            ],
        },
        (method) => ({ create: method.create() }),
    );
    const notesPackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), note],
    });
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const notes = objects.as(users.alice).client(notesPackage);
    const { scope } = objects;

    // trash one of two templates
    await notes.note.createTemplate({ scope, title: "Agenda" });
    await notes.note.createTemplate({ scope, title: "Minutes" });
    const roots = await notes.note.findMany({ scope, templates: "only" });
    const minutes = present(
        roots.find(({ title }) => title === "Minutes"),
        "the template's note",
    );
    await notes.note.delete({ scope, id: minutes.id });

    // expect it among the templates only where the trash is included
    const titles = async (query: Parameters<typeof notes.note.findMany>[0]) =>
        (await notes.note.findMany(query)).map(({ title }) => title).toSorted();
    expect({
        templates: await titles({ scope, templates: "only" }),
        trash: await titles({ scope, deleted: "only" }),
        both: await titles({ scope, templates: "only", deleted: "include" }),
    }).toEqual({ templates: ["Agenda"], trash: ["Minutes"], both: ["Agenda", "Minutes"] });
});

test("find a task but not its template", async () => {
    // serve a task and a template of the same title
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    await work.task.create({ scope, title: "Offsite" });
    await work.task.createTemplate({ scope, title: "Offsite" });

    // search the space's objects for the title
    const alice = userContext(users.alice, scope, { environment: objects.environment }).access();
    const { hits } = await objects.store.search(alice, scope, "offsite", { limit: 10 });

    expect(hits.map((hit) => [hit.row["title"], hit.reference.type])).toEqual([
        ["Offsite", "task"],
    ]);
});

test("save a sub-task as a template standing alone", async () => {
    // serve alice's space with a task and a sub-task
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    const parent = task.parentOf(task, launch.id);
    const draft = await work.task.create({ scope, title: "Draft", parent });

    // save the sub-task as a template, then create a task from it
    const plan = await work.task.saveTemplate({ scope, id: draft.id, title: "Draft plan" });
    const created = await work.task.create({ scope, template: plan, title: "Draft v2" });

    // read where the template's root and the created task stand
    const roots = await work.task.findMany({ scope, templates: "only" });
    const read = await work.task.get({ scope, id: created.id });

    expect({
        roots: roots.map((each) => [each.title, each.parent]),
        created: [read.title, read.parent],
    }).toEqual({ roots: [["Draft plan", null]], created: ["Draft v2", null] });
});

test("create from a template first among its siblings", async () => {
    // serve alice's space with two tasks and a template of the first
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    await work.task.create({ scope, title: "Ship" });
    const plan = await work.task.saveTemplate({ scope, id: launch.id, title: "Plan" });

    // create one from the template first, and one last
    await work.task.create({ scope, template: plan, title: "Brief", after: null });
    await work.task.create({ scope, template: plan, title: "Close" });
    const tasks = await work.task.findMany({ scope, orderBy: { position: "asc" } });

    expect(tasks.map((each) => each.title)).toEqual(["Brief", "Launch", "Ship", "Close"]);
});

test("copy a sub-task right after itself", async () => {
    // serve alice's space with a task and two sub-tasks
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    const parent = task.parentOf(task, launch.id);
    const draft = await work.task.create({ scope, title: "Draft", parent });
    await work.task.create({ scope, title: "Review", parent });

    // copy the first sub-task
    const copy = await work.task.copy({ scope, id: draft.id });
    const tasks = await work.task.findMany({ scope, orderBy: { position: "asc" } });
    const under = tasks.filter((each) => each.parent?.id === launch.id);

    // find the copy right after its source, under the same parent, numbered anew
    expect({
        order: under.map((each) => [each.title, each.id === copy.id]),
        isNumbered: copy.number !== null && copy.number !== draft.number,
    }).toEqual({
        order: [
            ["Draft", false],
            ["Draft", true],
            ["Review", false],
        ],
        isNumbered: true,
    });
});

test("copy a board with its cards and their stacks", async () => {
    // serve alice's space with a board of two cards, one stacking a third
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const plan = await work.board.create({ scope, title: "Plan" });
    const on = { scope, board: board.reference(scope, plan.id) };
    const idea = await work.card.create({ ...on, label: "Idea" });
    await work.card.create({ ...on, label: "Risk" });
    await work.card.create({ ...on, label: "Detail", parent: card.parentOf(card, idea.id) });

    // copy the board
    const copy = await work.board.copy({ scope, id: plan.id, title: "Plan v2" });

    // read each board's cards and stacks
    const cards = await work.card.findMany({ scope, orderBy: { position: "asc" } });
    const labels = new Map(cards.map((each) => [each.id, each.label]));
    const of = (id: string) => {
        const held = cards.filter((each) => each.board.id === id);

        return {
            top: held.filter((each) => each.parent === null).map((each) => each.label),
            stacked: held.flatMap((each) =>
                each.parent === null ? [] : [[each.label, labels.get(each.parent.id)]],
            ),
        };
    };

    // find the copy's own cards in the source's order and stacks
    const cardsOf = { top: ["Idea", "Risk"], stacked: [["Detail", "Idea"]] };
    expect({ source: of(plan.id), copy: of(copy.id) }).toEqual({
        source: cardsOf,
        copy: cardsOf,
    });
});

test("save a board as a template and create from it with its cards", async () => {
    // serve alice's space with a board of two cards, one stacking a third
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const sprint = await work.board.create({ scope, title: "Sprint" });
    const on = { scope, board: board.reference(scope, sprint.id) };
    const todo = await work.card.create({ ...on, label: "Todo" });
    await work.card.create({ ...on, label: "Done" });
    await work.card.create({ ...on, label: "Write", parent: card.parentOf(card, todo.id) });

    // save it as a template, then create a second board from it
    const plan = await work.board.saveTemplate({ scope, id: sprint.id, title: "Sprint plan" });
    const next = await work.board.create({ scope, template: plan, title: "Sprint 2" });

    // read each board's cards, the template's with the live ones
    const labels = async (id: string, templates: "exclude" | "include") => {
        const cards = await work.card.findMany({ scope, templates });

        return cards
            .filter((each) => each.board.id === id)
            .map((each) => each.label)
            .toSorted();
    };
    const saved = await work.board.findMany({ scope, templates: "only" });

    expect({
        template: await labels(present(saved[0], "the template board").id, "include"),
        next: await labels(next.id, "exclude"),
        source: await labels(sprint.id, "exclude"),
    }).toEqual({
        template: ["Done", "Todo", "Write"],
        next: ["Done", "Todo", "Write"],
        source: ["Done", "Todo", "Write"],
    });
});

test("create a template over a new board and create from it", async () => {
    // serve alice's space with no boards
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;

    // create a template, put a card on its board, then create a board from it
    const plan = await work.board.createTemplate({ scope, title: "Retro" });
    const [root] = await work.board.findMany({ scope, templates: "only" });
    const rootId = present(root, "the template's board").id;
    const on = { scope, board: board.reference(scope, rootId) };
    const wins = await work.card.create({ ...on, label: "Wins" });
    const next = await work.board.create({ scope, template: plan, title: "Retro 2" });

    // expect the root titled as the template and out of use, its card marked and copied
    const cards = await work.card.findMany({ scope });
    const added = await work.card.findMany({ scope, templates: "include" });
    const live = await work.board.findMany({ scope });
    expect({
        marked: added.find((each) => each.id === wins.id)?.templateId === plan.id,
        root: root?.title,
        live: live.map((each) => each.title),
        copied: cards.filter((each) => each.board.id === next.id).map((each) => each.label),
    }).toEqual({
        marked: true,
        root: "Retro",
        live: ["Retro 2"],
        copied: ["Wins"],
    });
});

test("refuse untemplated contents of templated types", () => {
    // declare templated shelves with untemplated books
    const shelf = defineObject(
        {
            name: "shelf",
            plural: "shelves",
            title: t`${plural(argument("count"), { one: "shelf", other: "shelves" })}`,
            scope: [principal.space],
            fields: { title: field.string() },
            traits: [
                shareable({}),
                tracked({ by: "write", contents: ["books"] }),
                templated({ by: "write" }),
            ],
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    );
    const book = defineObject(
        {
            name: "book",
            plural: "books",
            title: t`${plural(argument("count"), { one: "book", other: "books" })}`,
            scope: [principal.space],
            fields: {
                shelf: field.reference(shelf, { delete: "cascade" }).local().inverse("books"),
            },
            access: { permissions: { read: through("shelf", "read") } },
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    );

    expect(() => new RelationGraph([shelf, book])).toThrow(
        new TypeError("object 'book' must be templated like its owner 'shelf'"),
    );
});

test("refuse a template outside the created object's scope", async () => {
    // serve alice's space with a template, and a reference to it in another scope
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    const plan = await work.task.saveTemplate({ scope, id: launch.id, title: "Plan" });
    const elsewhere = { ...plan, scope: Scope.universe.id };

    await expect(
        work.task.create({ scope, template: elsewhere, title: "Brief" }),
    ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: `template '${plan.id}' is invalid: it must be a template in scope '${scope}'`,
    });
});

test("keep one default template per type", async () => {
    // serve alice's space with two templates of tasks
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const templates = objects.as(users.alice).client(objectPackage).template;
    const scope = objects.scope;
    const launch = await work.task.create({ scope, title: "Launch" });
    const plan = await work.task.saveTemplate({ scope, id: launch.id, title: "Plan" });
    const brief = await work.task.saveTemplate({ scope, id: launch.id, title: "Brief" });

    // make each the default in turn, then clear it
    const defaults = async () => {
        const found = await templates.findMany({ scope, where: { isDefault: true } });

        return found.map(({ title }) => title);
    };
    await templates.setDefault({ scope, id: plan.id });
    const first = await defaults();
    await templates.setDefault({ scope, id: brief.id });
    const second = await defaults();
    await templates.clearDefault({ scope, id: brief.id });

    expect({ first, second, cleared: await defaults() }).toEqual({
        first: ["Plan"],
        second: ["Brief"],
        cleared: [],
    });
});

test("repeat a template on its timing", async () => {
    // serve alice's space with a task repeating a week from tomorrow at nine
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const work = objects.as(users.alice).client(workPackage);
    const templates = objects.as(users.alice).client(objectPackage).template;
    const scope = objects.scope;
    const review = await work.task.create({ scope, title: "Weekly review" });
    const now = objects.environment.clock.now();
    const monday = TimeZone.date("UTC", now);
    const plan = await work.task.repeat({
        scope,
        id: review.id,
        title: "Weekly review",
        timing: {
            timing: "calendar",
            rule: { frequency: "daily", interval: 7 },
            startsOn: PlainDate.add(monday, { days: 1 }),
            at: "09:00",
            timezone: "UTC",
        },
    });
    const first = TimeZone.instant("UTC", PlainDate.add(monday, { days: 1 }), "09:00");

    // create the task again once due, none before
    const titles = async () => {
        const tasks = await work.task.findMany({ scope, templates: "exclude" });

        return tasks.map(({ title }) => title);
    };
    const next = async () => (await templates.get({ scope, id: plan.id })).nextAt;
    await settleControl(objects.store);
    const before = { tasks: await titles(), nextAt: await next() };
    await objects.simulation.jump(first);
    await settleControl(objects.store);
    const due = { tasks: await titles(), nextAt: await next() };

    // stop repeating
    await templates.repeat({ scope, id: plan.id });
    const stopped = await templates.get({ scope, id: plan.id });

    expect({ before, due, stopped: [stopped.timing, stopped.nextAt] }).toEqual({
        before: { tasks: ["Weekly review"], nextAt: first },
        due: { tasks: ["Weekly review", "Weekly review"], nextAt: first + 7 * DAY },
        stopped: [null, null],
    });
});

test("refuse untemplated children of templated types", () => {
    expect(() => declareChecklist(true)).not.toThrow();
    expect(() => declareChecklist(false)).toThrow(
        new TypeError("object 'checklist' must be templated like its parent 'task'"),
    );
});

test("pick a template of the created type", () => {
    // read the template input of a task's creation
    const input = ActionCall.of(task, "create").inputs.find(({ name }) => name === "template");

    expect(input?.type).toEqual({
        kind: "object",
        types: [template.typeReference],
        source: "picked",
        where: { of: task.typeReference },
        within: undefined,
        isSeveral: false,
        typesByChoice: undefined,
        under: undefined,
        initial: { of: task.typeReference, isDefault: true },
    });
});

/** Declare a copied checklist under tasks, templated or not. */
function declareChecklist(isTemplated: boolean) {
    return defineObject(
        {
            name: "checklist",
            plural: "checklists",
            title: t`${plural(argument("count"), { one: "checklist", other: "checklists" })}`,
            scope: [principal.space],
            fields: { title: field.string() },
            access: { permissions: ["create", "write"] },
            traits: [
                nested({ in: task, add: "write" }),
                ...(isTemplated ? [templated({ by: "write" })] : []),
            ],
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    ).requireValid();
}

test("start an object in the state its values meet, created or copied", async () => {
    // serve orders that start paid once they have a receipt
    const order = defineObject(
        {
            name: "order",
            plural: "orders",
            title: t`${plural(argument("count"), { one: "order", other: "orders" })}`,
            scope: [principal.space],
            fields: {
                title: field.string(),
                receipt: field.string().optional(),
                status: field.state({
                    initial: "open",
                    starts: { paid: { receipt: { isNotNull: true } } },
                    final: ["shipped"],
                    moves: "any",
                    states: {
                        open: { title: t`Open` },
                        paid: { title: t`Paid` },
                        shipped: { title: t`Shipped` },
                    },
                    transitions: {},
                }),
            },
            traits: [templated({ by: "write" }), shareable({})],
        },
        (method) => ({ create: method.create(), copy: method.copy(), get: method.get() }),
    );
    const shopPackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), order],
    });
    await using objects = await TestObjectStore.open({
        packages: [shopPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const shop = objects.as(users.alice).client(shopPackage);
    const scope = objects.scope;

    // create orders without a receipt, with one, and with a state of its own
    const receipt = "receipt-1";
    const open = await shop.order.create({ scope, title: "Open" });
    const paid = await shop.order.create({ scope, title: "Paid", receipt });
    const shipped = await shop.order.create({
        scope,
        title: "Shipped",
        receipt,
        status: "shipped",
    });

    // copy orders, and create one from a template with a receipt
    const plan = await shop.order.saveTemplate({ scope, id: shipped.id, title: "Template" });
    const rows = [
        open,
        paid,
        shipped,
        await shop.order.copy({ scope, id: open.id, title: "Open copy" }),
        await shop.order.copy({ scope, id: shipped.id, title: "Paid copy" }),
        await shop.order.create({ scope, template: plan, title: "From template" }),
    ];

    expect(rows.map(({ title, status }) => [title, status])).toEqual([
        ["Open", "open"],
        ["Paid", "paid"],
        ["Shipped", "shipped"],
        ["Open copy", "open"],
        ["Paid copy", "paid"],
        ["From template", "paid"],
    ]);
});

test("copy as the type creates, guarded fields included", async () => {
    // serve visits with a rank only their author writes, whose creation runs logic of its own
    const created: unknown[] = [];
    const visit = defineObject(
        {
            name: "visit",
            plural: "visits",
            title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
            scope: [principal.space],
            fields: {
                author: field.reference(principal.user).caller().relate("author"),
                title: field.string(),
                rank: field.integer().default(0).guardWrite("write"),
            },
            access: {
                relations: { author: { subjects: [principal.user] } },
                permissions: { write: relation("author") },
                reserved: ["write"],
            },
            traits: [shareable({})],
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    ).implement({
        methods: {
            create: async (call, next) => {
                created.push(call.input.title);

                return await next();
            },
        },
    });
    const visitPackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), visit],
    });
    await using objects = await TestObjectStore.open({
        packages: [visitPackage],
        owners: [users.alice, users.bob].map((id) =>
            principal.user.reference(Scope.universe.id, id),
        ),
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(visitPackage);
    const bob = objects.as(users.bob).client(visitPackage);

    // copy a ranked visit as its author and as another person, who becomes the copy's author
    const { id } = await alice.visit.create({ scope, title: "First", rank: 3 });
    const own = await alice.visit.copy({ scope, id, title: "Own" });
    const other = await bob.visit.copy({ scope, id, title: "Other" });

    expect({ created, ranks: [own, other].map(({ title, rank }) => [title, rank]) }).toEqual({
        created: ["First", "Own", "Other"],
        ranks: [
            ["Own", 3],
            ["Other", 3],
        ],
    });
});

test("copy a private object as private", async () => {
    await using objects = await TestObjectStore.open({
        packages: [workPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const { board: boards } = objects.as(users.alice).client(workPackage);

    // copy a private board
    const { id } = await boards.create({ scope, title: "Private", access: "private" });
    const copied = await boards.copy({ scope, id, title: "Copy" });

    expect([copied.title, copied.access]).toEqual(["Copy", "private"]);
});
