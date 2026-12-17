import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { through } from "@destack/access";
import { now } from "@destack/db";
import { defineObject, field, nested } from "../index.ts";
import { space } from "../test/space.ts";
import { ObjectAppearance } from "./appearance.ts";
import { ObjectView } from "./view.ts";
import { ValueType } from "./value.ts";

/** The source locale, which renders a message title as written. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Projects with a fixed icon, presented with every default. */
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
    scope: space,
    fields: { name: field.string(), lead: field.string().optional() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    presentable: { icon: "folder" },
});

/** Tasks in a project, with a state, a due time and a declared card. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    scope: space,
    fields: {
        title: field.string(),
        state: field.enum(["todo", "started", "done"]),
        project: field.reference(project),
        dueAt: field.time().optional(),
        notes: field.text().optional(),
    },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    presentable: {
        color: true,
        card: ["state", "dueAt"],
    },
});

/** The open tasks on a board, as a page declares them. */
const OPEN = ObjectView.of({
    name: "open",
    title: t`Open`,
    where: { state: { ne: "done" } },
    layout: { kind: "board" },
    groupBy: ["state"],
});

/** Apps titled by a message, as packages title them. */
const app = defineObject({
    name: "app",
    plural: "apps",
    title: t`${plural(argument("count"), { one: "app", other: "apps" })}`,
    scope: space,
    fields: { title: field.message() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
});

/** Where views show: for nobody, at noon of 2026-11-19 in Zurich. */
const CONTEXT = {
    subject: undefined,
    scope: "space-1",
    installation: undefined,
    moment: { now: Date.UTC(2026, 10, 19, 12), timeZone: "Europe/Zurich" },
};

/** A space's project, as a record. */
const PROJECT = { id: "project-1", scope: "space-1", name: "Launch", lead: null, icon: null };

/** A task in the project, as a record. */
const TASK = {
    id: "task-1",
    scope: "space-1",
    title: "Write docs",
    state: "started",
    project: project.reference("space-1", "project-1"),
    dueAt: 1000,
    notes: "a long note",
    color: "cyan",
    icon: null,
};

test("derive views and narrow queries by a declared one", () => {
    // read the task's derived views, and extend a query by a page's view
    const query = task.narrow(OPEN, { where: { project: { id: "project-1" } } }, CONTEXT);

    expect({
        views: task.views.map((view) => view.name),
        defaults: [task.view.name, project.view.name],
        query,
    }).toEqual({
        views: ["table", "list", "board", "calendar-due-at"],
        defaults: ["table", "table"],
        query: {
            where: { AND: [{ project: { id: "project-1" } }, { state: { ne: "done" } }] },
            orderBy: { state: "asc" },
        },
    });
});

test("read the type's icon without a presented one", () => {
    // declare an icon beside the type's name, and present none
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        icon: "square",
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        presentable: {},
    });
    const row = { id: "note-1", scope: "space-1", title: "Groceries" };

    expect(ObjectAppearance.icon(note, row, SOURCE)).toEqual({ icon: "square" });
});

test("read appearance and card", () => {
    expect({
        appearance: ObjectAppearance.of(task, TASK, CONTEXT, SOURCE),
        projectAppearance: ObjectAppearance.of(project, PROJECT, CONTEXT, SOURCE),
        cards: [task.card, project.card],
        properties: [task.properties, project.properties],
    }).toEqual({
        appearance: {
            title: "Write docs",
            isUntitled: false,
            icon: undefined,
            color: "cyan",
            card: { state: "started", dueAt: 1000 },
        },
        projectAppearance: {
            title: "Launch",
            isUntitled: false,
            icon: { icon: "folder" },
            color: undefined,
            card: {},
        },
        cards: [["state", "dueAt"], ["lead"]],
        properties: [["state", "project", "dueAt"], ["lead"]],
    });
});

test("color an object without a stored color by its id when its type asks", () => {
    // define labels colored by their id while they store no color
    const label = defineObject({
        name: "label",
        plural: "labels",
        title: t`${plural(argument("count"), { one: "label", other: "labels" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        presentable: { color: { unset: "id" } },
    });
    const of = (type: typeof task | typeof label, id: string, color: string | null) =>
        ObjectAppearance.of(type, { ...TASK, name: "Bug", id, color }, CONTEXT, SOURCE).color;

    // expect one hue per label id every time, a stored color over it, and none for a task
    expect({
        labels: [
            of(label, "label-1", null),
            of(label, "label-2", null),
            of(label, "label-1", null),
        ],
        stored: of(label, "label-1", "red"),
        task: of(task, "task-1", null),
    }).toEqual({ labels: ["blue", "cyan", "blue"], stored: "red", task: undefined });
});

test("read an untitled object as its type only under another type", () => {
    // define a tree of pages and the notes on a page, neither titled
    const access = {
        permissions: { read: through("scope", "read"), write: through("scope", "read") },
    } as const;
    const page = defineObject({
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { title: field.string().default("") },
        access,
        traits: [nested({ in: "self", optional: true, add: "write" })],
    });
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string().default("") },
        access,
        traits: [nested({ in: page, add: "write" })],
    });
    const row = { id: "x1", scope: "space-1", title: "" };

    // expect a page in the tree untitled, and a note read as its type
    expect({
        page: ObjectAppearance.title(page, { ...row, parent: null }, SOURCE),
        note: ObjectAppearance.title(note, { ...row, parent: "x0" }, SOURCE),
    }).toEqual({ page: "Untitled", note: "Note" });
});

test("color by first condition", () => {
    // define chores colored by conditions rather than a stored color
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            title: field.string(),
            state: field.enum(["todo", "blocked", "done"]),
            dueAt: field.time().optional(),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        presentable: {
            color: [
                {
                    where: { dueAt: { lt: now.start("day") }, state: { ne: "done" } },
                    swatch: "red",
                },
                { where: { state: "blocked" }, swatch: "yellow" },
            ],
        },
    });
    const yesterday = Date.UTC(2026, 10, 18, 9);
    const rows = [
        { id: "c1", scope: "space-1", title: "Pay", state: "blocked", dueAt: yesterday },
        { id: "c2", scope: "space-1", title: "Plan", state: "blocked", dueAt: null },
        { id: "c3", scope: "space-1", title: "Ship", state: "done", dueAt: yesterday },
    ];

    expect({
        colors: rows.map((row) => ObjectAppearance.of(chore, row, CONTEXT, SOURCE).color),
        stored: Object.hasOwn(chore.fields, "color"),
    }).toEqual({ colors: ["red", "yellow", undefined], stored: false });
});

test("title every type", () => {
    // declare types titled by name, by a message, by a key, by a prefixed or plain number, or by none
    const base = {
        scope: space,
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
    };
    const named = defineObject({
        ...base,
        name: "folder",
        plural: "folders",
        title: t`Folders`,
        fields: { name: field.string() },
    });
    const labelled = defineObject({
        ...base,
        name: "plan",
        plural: "plans",
        title: t`Plans`,
        fields: { name: field.message() },
    });
    const keyed = defineObject({
        ...base,
        name: "mount",
        plural: "mounts",
        title: t`Mounts`,
        key: "handle",
        fields: { handle: field.string() },
    });
    const bare = defineObject({
        ...base,
        name: "receipt",
        plural: "receipts",
        title: t`Receipts`,
        fields: { at: field.number() },
    });
    const counted = defineObject({
        ...base,
        name: "invoice",
        plural: "invoices",
        title: t`Invoices`,
        fields: { at: field.number() },
        numbered: { prefix: "INV-" },
    });
    const cycled = defineObject({
        ...base,
        name: "cycle",
        plural: "cycles",
        title: t`${plural(argument("count"), { one: "cycle", other: "cycles" })}`,
        fields: { at: field.number() },
        numbered: true,
    });
    const row = { id: "x1", scope: "space-1" };

    // read each title, and no decoration fields without the trait
    expect({
        named: ObjectAppearance.of(named, { ...row, name: "Archive" }, CONTEXT, SOURCE),
        labelled: ObjectAppearance.of(labelled, { ...row, name: t`Pro` }, CONTEXT, SOURCE).title,
        keyed: ObjectAppearance.title(keyed, { ...row, handle: "tasks" }, SOURCE),
        bare: ObjectAppearance.of(bare, { ...row, at: 1 }, CONTEXT, SOURCE).title,
        counted: ObjectAppearance.title(counted, { ...row, at: 1, number: 7 }, SOURCE),
        cycled: ObjectAppearance.title(cycled, { ...row, at: 1, number: 3 }, SOURCE),
        fields: [named, labelled, bare].map((type) => type.presentation.title),
        decorated: Object.hasOwn(named.fields, "icon") || Object.hasOwn(named.fields, "color"),
    }).toEqual({
        named: {
            title: "Archive",
            isUntitled: false,
            icon: undefined,
            color: undefined,
            card: {},
        },
        labelled: "Pro",
        keyed: "tasks",
        bare: "Untitled",
        counted: "INV-7",
        cycled: "Cycle 3",
        fields: ["name", "name", undefined],
        decorated: false,
    });

    // show the fields beside a numbered title, as the title reads the number
    expect([counted.properties, cycled.properties]).toEqual([["at"], ["at"]]);
});

test("read columns outside fields", () => {
    expect([task.valueType("id"), task.valueType("revision")]).toEqual([
        { kind: "text", form: "plain" },
        { kind: "number" },
    ]);
});

test("read message fields in the locale", () => {
    // read a stored message as the text the locale renders
    const type = app.valueType("title");

    expect(type.kind === "message" && ValueType.text(type, t`Notes`, SOURCE)).toBe("Notes");
});
