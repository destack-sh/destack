import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { through } from "@destack/access";
import { now } from "@destack/db";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { ObjectAppearance } from "./appearance.ts";
import { ObjectView } from "./view.ts";
import { ObjectValue } from "./value.ts";

/** The source locale, which renders a message title as written. */
const SOURCE = Localization.of(SOURCE_LOCALE, []);

/** Projects with a fixed icon, presented with every default. */
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "Project", other: "Projects" })}`,
    scope: space,
    fields: { name: field.string(), lead: field.string().optional() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    presentable: { icon: "folder" },
});

/** Tasks in a project, with a state, a due time, a declared card, and a declared view. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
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
        views: [
            {
                name: "open",
                title: t`Open`,
                where: { state: { ne: "done" } },
                layout: { kind: "board" },
                groupBy: ["state"],
            },
        ],
    },
});

/** Apps titled by a message, as packages title them. */
const app = defineObject({
    name: "app",
    plural: "apps",
    title: t`${plural(argument("count"), { one: "App", other: "Apps" })}`,
    scope: space,
    fields: { title: field.message() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
});

/** Where views show: for nobody, at noon of 2026-11-19 in Vienna. */
const CONTEXT = {
    subject: undefined,
    scope: "space-1",
    installation: undefined,
    moment: { now: Date.UTC(2026, 10, 19, 12), timeZone: "Europe/Vienna" },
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

test("offer declared views first", () => {
    // read the task's views, and extend a query by the declared one
    const [open] = task.views;
    const query = task.viewed(
        ObjectView.parse(open),
        { where: { project: { id: "project-1" } } },
        CONTEXT,
    );

    expect({
        views: task.views.map((view) => view.name),
        defaults: [task.view.name, project.view.name],
        query,
    }).toEqual({
        views: ["open"],
        defaults: ["open", "table"],
        query: {
            where: { AND: [{ project: { id: "project-1" } }, { state: { ne: "done" } }] },
            orderBy: { state: "asc" },
        },
    });
});

test("read appearance and card", () => {
    expect({
        appearance: ObjectAppearance.of(task, TASK, CONTEXT, SOURCE, undefined),
        projectAppearance: ObjectAppearance.of(project, PROJECT, CONTEXT, SOURCE, undefined),
        cards: [task.card, project.card],
        shown: [task.shown, project.shown],
    }).toEqual({
        appearance: {
            title: "Write docs",
            icon: undefined,
            color: "cyan",
            card: [
                { kind: "choice", value: "started", title: "started" },
                { kind: "time", value: 1000, precision: "minute" },
            ],
        },
        projectAppearance: {
            title: "Launch",
            icon: { icon: "folder" },
            color: undefined,
            card: [{ kind: "absent" }],
        },
        cards: [["state", "dueAt"], ["lead"]],
        shown: [["state", "project", "dueAt"], ["lead"]],
    });
});

test("color by first condition", () => {
    // define chores colored by conditions rather than a stored color
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "Chore", other: "Chores" })}`,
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
        colors: rows.map(
            (row) => ObjectAppearance.of(chore, row, CONTEXT, SOURCE, undefined).color,
        ),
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
        title: t`${plural(argument("count"), { one: "Cycle", other: "Cycles" })}`,
        fields: { at: field.number() },
        numbered: true,
    });
    const row = { id: "x1", scope: "space-1" };

    // read each title, and no decoration fields without the trait
    expect({
        named: ObjectAppearance.of(named, { ...row, name: "Archive" }, CONTEXT, SOURCE, undefined),
        labelled: ObjectAppearance.of(
            labelled,
            { ...row, name: t`Pro` },
            CONTEXT,
            SOURCE,
            undefined,
        ).title,
        keyed: ObjectAppearance.title(keyed, { ...row, handle: "tasks" }, SOURCE, undefined),
        bare: ObjectAppearance.of(bare, { ...row, at: 1 }, CONTEXT, SOURCE, undefined).title,
        counted: ObjectAppearance.title(counted, { ...row, at: 1, number: 7 }, SOURCE, undefined),
        cycled: ObjectAppearance.title(cycled, { ...row, at: 1, number: 3 }, SOURCE, undefined),
        fields: [named, labelled, bare].map((type) => type.presentation.title),
        decorated: Object.hasOwn(named.fields, "icon") || Object.hasOwn(named.fields, "color"),
    }).toEqual({
        named: { title: "Archive", icon: undefined, color: undefined, card: [] },
        labelled: "Pro",
        keyed: "tasks",
        bare: "x1",
        counted: "INV-7",
        cycled: "Cycle 3",
        fields: ["name", "name", undefined],
        decorated: false,
    });
});

test("read columns outside fields", () => {
    expect([
        ObjectValue.of(task, "id", "task-1", SOURCE),
        ObjectValue.of(task, "revision", 6, SOURCE),
        ObjectValue.of(task, "tags", { area: "launch" }, SOURCE),
    ]).toEqual([
        { kind: "text", value: "task-1" },
        { kind: "number", value: 6 },
        { kind: "json", value: { area: "launch" } },
    ]);
});

test("read message fields in the locale", () => {
    // read a stored message as the text the locale renders
    expect(ObjectValue.of(app, "title", t`Notes`, SOURCE)).toEqual({
        kind: "text",
        value: "Notes",
    });
});
