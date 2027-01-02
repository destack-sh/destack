import { numbered } from "../trait/numbered.ts";
import { presentable, Presentation } from "../trait/presentable.ts";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { Contact, through } from "@destack/access";
import { Hue } from "@destack/style";
import { now } from "@destack/db";
import { defineObject, field, file, nested } from "../index.ts";
import { space } from "../test/space.ts";
import { ObjectAppearance } from "./appearance.ts";
import { Layout } from "./layout.ts";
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
    traits: [presentable({ icon: "folder" })],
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
    traits: [
        presentable({
            color: true,
            card: ["state", "dueAt"],
        }),
    ],
});

/** Remarks on a project, with a text and no title. */
const remark = defineObject({
    name: "remark",
    plural: "remarks",
    title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
    scope: space,
    fields: { project: field.reference(project), body: field.text() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [presentable({ card: ["project"] })],
});

/** The open tasks on a board, as a page declares them. */
const OPEN = Layout.of({
    name: "open",
    title: t`Open`,
    where: { state: { ne: "done" } },
    display: { kind: "board" },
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

/** Where layouts show: for nobody, at noon of 2026-11-19 in Zurich. */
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

/** List the layouts of a page type. */
function layoutsOf(layouts: readonly Layout[], isNested: boolean): readonly Layout[] {
    return defineObject({
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [
            presentable({ layouts }),
            ...(isNested ? [nested({ in: "self", optional: true, add: "write" })] : []),
        ],
    }).layouts;
}

test("derive layouts and narrow queries by a declared one", () => {
    // read the task's derived layouts, and extend a query by a page's layout
    const query = task.narrow(OPEN, { where: { project: { id: "project-1" } } }, CONTEXT);

    expect({
        layouts: task.layouts.map((layout) => layout.name),
        defaults: [task.layout.name, project.layout.name],
        query,
    }).toEqual({
        layouts: ["table", "list", "calendar-due-at"],
        defaults: ["table", "table"],
        query: {
            where: { AND: [{ project: { id: "project-1" } }, { state: { ne: "done" } }] },
            orderBy: { state: "asc" },
        },
    });
});

test("offer objects that nest as a tree beside their declared layouts", () => {
    // declare one type without a tree and one with
    const flat = Layout.of({ name: "all", title: "All", display: { kind: "list" } });
    const nesting = Layout.of({
        name: "nesting",
        title: "Nesting",
        children: "tree",
        display: { kind: "table" },
    });

    expect([
        layoutsOf([flat], true),
        layoutsOf([flat, nesting], true),
        layoutsOf([flat], false),
    ]).toEqual([[flat, Layout.tree], [flat, nesting], [flat]]);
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
        traits: [presentable({})],
    });
    const row = { id: "note-1", scope: "space-1", title: "Groceries" };

    expect(ObjectAppearance.icon(note, row, SOURCE)).toEqual({ icon: "square" });
});

test("read the icon of an object, else of its choice", () => {
    // present people and organizations by their picture, else by their kind
    const party = defineObject({
        name: "party",
        plural: "parties",
        title: t`${plural(argument("count"), { one: "party", other: "parties" })}`,
        icon: "square",
        scope: space,
        fields: {
            name: field.string(),
            kind: field.enum({
                person: { title: t`Person`, icon: "circle-user" },
                organization: { title: t`Organization`, icon: "building" },
            }),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [
            presentable({
                icon: { choice: "kind", limits: { accept: ["image/*"] }, portraits: ["person"] },
            }),
        ],
    });
    const row = { id: "party-1", scope: "space-1", name: "Studio Nord", kind: "organization" };
    const rows = [
        row,
        { ...row, icon: null },
        { ...row, icon: { icon: "folder" } },
        { ...row, kind: "person" },
    ];
    const icons = rows.map((each) => ObjectAppearance.icon(party, each, SOURCE));
    const portraits = rows.map((each) => ObjectAppearance.isPortrait(party, each));

    // expect icons, portraits and both columns
    expect({ icons, portraits, columns: Presentation.columns(party.presentation) }).toEqual({
        icons: [{ icon: "building" }, { icon: "building" }, { icon: "folder" }, undefined],
        portraits: [false, false, false, true],
        columns: ["name", "icon", "kind"],
    });
});

test("read the avatar shape of the type", () => {
    const robot = defineObject({
        name: "robot",
        plural: "robots",
        title: t`${plural(argument("count"), { one: "robot", other: "robots" })}`,
        scope: space,
        fields: { name: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [presentable({ shape: "bot" })],
    });
    const row = { id: "robot-1", scope: "space-1", name: "Marvin" };

    expect(ObjectAppearance.of(robot, row, CONTEXT, SOURCE)).toEqual({
        title: "Marvin",
        isUntitled: false,
        shape: "bot",
        card: {},
    });
});

test("read an image file as its own icon", () => {
    // read an image, and a document that has no picture
    const content = {
        parts: ["0".repeat(64)],
        size: 4,
        name: "dusk.png",
        type: "image/png",
        image: { width: 4, height: 2 },
        signature: "AAAA",
    };
    const image = { id: "file-1", scope: "space-1", name: "dusk.png", content };
    const plan = { ...image, content: { ...content, type: "text/plain", image: null } };

    expect([image, plan].map((row) => ObjectAppearance.icon(file, row, SOURCE))).toEqual([
        { file: content },
        { icon: "file" },
    ]);
    expect([
        Presentation.imageField(file.presentation),
        Presentation.imageField(project.presentation),
    ]).toEqual(["content", "icon"]);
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
        traits: [
            presentable({
                color: [
                    {
                        where: { dueAt: { lt: now.start("day") }, state: { ne: "done" } },
                        swatch: "red",
                    },
                    { where: { state: "blocked" }, swatch: "yellow" },
                ],
            }),
        ],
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

test("report an object unread by the condition of its type", () => {
    // define parcels unread while they have an unread note
    const parcel = defineObject(
        {
            name: "parcel",
            plural: "parcels",
            title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
            scope: space,
            fields: { title: field.string(), unreadCount: field.rollup("count", "notes") },
            access: { permissions: { read: through("scope", "read") } },
            traits: [presentable({ unread: { when: { unreadCount: { gt: 0 } }, read: "open" } })],
        },
        (method) => ({ open: method.mutation({ title: t`Open`, permission: "read" }) }),
    );
    const rows = [0, 2].map((unreadCount) => ({ id: "parcel-1", title: "Books", unreadCount }));

    // read a type without a condition as read
    expect({
        parcels: rows.map((row) => parcel.isUnread(row, CONTEXT)),
        project: project.isUnread(PROJECT, CONTEXT),
    }).toEqual({ parcels: [false, true], project: false });
});

test("refuse to mark as read by a method the type lacks", () => {
    const parcel = defineObject({
        name: "parcel",
        plural: "parcels",
        title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
        scope: space,
        fields: { title: field.string(), isRead: field.boolean() },
        access: { permissions: { read: through("scope", "read") } },
        traits: [presentable({ unread: { when: { isRead: false }, read: "open" } })],
    });

    expect(() => parcel.requireValid()).toThrow(
        new TypeError("object 'parcel' marks as read by 'open', which is not a method of it"),
    );
});

test("leave a subtitle of a related object to lists", () => {
    // describe a parcel by the text of its largest note
    const parcel = defineObject({
        name: "parcel",
        plural: "parcels",
        title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
        scope: space,
        fields: {
            title: field.string(),
            preview: field.rollup("max", "notes", { column: "text" }),
        },
        access: { permissions: { read: through("scope", "read") } },
        traits: [presentable({ subtitle: "preview" })],
    });
    const row = { id: "parcel-1", title: "Books", preview: "Left at the door" };

    expect({
        subtitle: parcel.presentation.subtitle,
        appearance: parcel.appearance(row, CONTEXT, SOURCE),
    }).toEqual({
        subtitle: "preview",
        appearance: { title: "Books", isUntitled: false, card: {} },
    });
});

test("color a contact by its name, else by its address", () => {
    // look at one contact with a name and without
    const contact = Contact.email("mira@studio.example");
    const named = ObjectAppearance.contact(contact, "Mira Sander");
    const unnamed = ObjectAppearance.contact(contact);
    expect(ObjectAppearance.contact(contact, contact.address)).toEqual(unnamed);

    expect([named, unnamed]).toEqual([
        {
            title: "Mira Sander",
            isUntitled: false,
            isPortrait: true,
            color: Hue.of("Mira Sander"),
            description: "mira@studio.example",
            card: {},
        },
        {
            title: "mira@studio.example",
            isUntitled: false,
            isPortrait: true,
            color: Hue.of("mira@studio.example"),
            card: {},
        },
    ]);
});

test("show a value in the strongest tone whose condition the object meets", () => {
    // define disks whose use warns, then tells of a problem, and whose name has no tone
    const disk = defineObject({
        name: "disk",
        plural: "disks",
        title: t`${plural(argument("count"), { one: "disk", other: "disks" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t`title`),
            used: field.integer().labeled(t`used`),
        },
        traits: [
            presentable({
                properties: [
                    "title",
                    {
                        field: "used",
                        tone: { danger: { used: { gte: 95 } }, warning: { used: { gte: 80 } } },
                    },
                ],
            }),
        ],
    });
    const tones = [50, 80, 95].map((used) => {
        const row = { id: "d1", scope: "space-1", title: "Data", used };

        return disk.properties.map((name) => ObjectAppearance.tone(disk, name, row, CONTEXT));
    });

    expect(tones).toEqual([
        [undefined, undefined],
        [undefined, "warning"],
        [undefined, "danger"],
    ]);
});

test("show a property only on objects meeting its condition", () => {
    // define chores whose reason shows only once they are blocked
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            title: field.string(),
            state: field.enum(["todo", "blocked", "done"]).labeled(t`state`),
            reason: field
                .string()
                .optional()
                .labeled(t`reason`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [
            presentable({
                properties: ["state", { field: "reason", where: { state: "blocked" } }],
            }),
        ],
    });
    const blocked = { id: "c1", scope: "space-1", title: "Pay", state: "blocked", reason: null };
    const done = { id: "c2", scope: "space-1", title: "Ship", state: "done", reason: null };

    expect({
        properties: chore.properties,
        blocked: chore.properties.map((name) =>
            ObjectAppearance.isShown(chore, name, blocked, CONTEXT),
        ),
        done: chore.properties.map((name) => ObjectAppearance.isShown(chore, name, done, CONTEXT)),
    }).toEqual({ properties: ["state", "reason"], blocked: [true, true], done: [true, false] });
});

test("show an object by its kind, and a member only on objects meeting its condition", () => {
    // define marks of two kinds, whose dash shows only on lines
    const mark = defineObject({
        name: "mark",
        plural: "marks",
        title: t`${plural(argument("count"), { one: "mark", other: "marks" })}`,
        scope: space,
        fields: {
            label: field.string().labeled(t`label`),
            look: field
                .struct({
                    color: field.string().labeled(t`color`),
                    dash: field.string().labeled(t`dash`),
                })
                .labeled(t`look`),
            form: field
                .variant({
                    line: { title: t`Line`, icon: "minus", members: {} },
                    text: { title: t`Text`, icon: "type", members: {} },
                })
                .labeled(t`kind`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [
            presentable({
                title: "label",
                icon: { choice: "form" },
                properties: [{ field: "look", members: { dash: { form: { kind: "line" } } } }],
            }),
        ],
    });
    const look = { color: "red", dash: "solid" };
    const line = { id: "m1", scope: "space-1", label: "", look, form: { kind: "line" } };
    const text = { id: "m2", scope: "space-1", label: "Hi", look, form: { kind: "text" } };

    // read each row's look, and the members it shows
    const read = (row: typeof line) => {
        const { title, isUntitled, icon } = ObjectAppearance.of(mark, row, CONTEXT, SOURCE);
        const shown = ["color", "dash"].filter((member) =>
            ObjectAppearance.isShown(mark, `look.${member}`, row, CONTEXT),
        );

        return { title, isUntitled, icon, shown };
    };

    expect([read(line), read(text)]).toEqual([
        { title: "Line", isUntitled: true, icon: { icon: "minus" }, shown: ["color", "dash"] },
        { title: "Hi", isUntitled: false, icon: { icon: "type" }, shown: ["color"] },
    ]);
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
        traits: [numbered({ prefix: "INV-" })],
    });
    const cycled = defineObject({
        ...base,
        name: "cycle",
        plural: "cycles",
        title: t`${plural(argument("count"), { one: "cycle", other: "cycles" })}`,
        fields: { at: field.number() },
        traits: [numbered()],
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

test("label an object without a key by its title", () => {
    const campaign = defineObject({
        name: "campaign",
        plural: "campaigns",
        title: t`${plural(argument("count"), { one: "campaign", other: "campaigns" })}`,
        scope: space,
        key: "key",
        fields: { name: field.string(), key: field.string().optional() },
        traits: [presentable({ title: "name" })],
    });

    expect(
        [null, "LAUNCH"].map((key) =>
            ObjectAppearance.label(campaign, { name: "Launch", key }, SOURCE),
        ),
    ).toEqual(["Launch", "LAUNCH"]);
});

test("title an object by its first words", () => {
    // read a text of two lines with a node, and one without words
    const body = [
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Ship " },
        { text: "on Friday", marks: { bold: true } },
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Then rest" },
    ];
    const read = [{ body }, { body: [] }, {}].map((row) => {
        const { title, isUntitled } = ObjectAppearance.of(remark, row, CONTEXT, SOURCE);

        return { title, isUntitled };
    });

    expect(read).toEqual([
        { title: "Ship on Friday", isUntitled: false },
        { title: "Untitled", isUntitled: true },
        { title: "Untitled", isUntitled: true },
    ]);
});
