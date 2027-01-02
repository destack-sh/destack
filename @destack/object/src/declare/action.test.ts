import { testIdentity } from "../test/index.ts";
import { none, principal, Role, through } from "@destack/access";
import { now } from "@destack/db";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { PackageVersion, PackageId } from "@destack/package";
import {
    Hours,
    Identifier,
    type JsonObject,
    JsonValue,
    present,
    schema,
    toJsonSchema,
} from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Scope } from "@destack/sync";
import { expect, expectTypeOf, onTestFinished, refusal, test } from "@destack/test";
import { relationship, role } from "../access/index.ts";
import { ObjectRemote } from "../client/index.ts";
import { DeviceReplica } from "../device/index.ts";
import { testSimulation } from "../test/world.ts";
import { field } from "../field/index.ts";
import { ActionInput } from "./input.ts";
import { defineObject, device, ObjectType } from "../object/index.ts";
import { file } from "../file/index.ts";
import { timed } from "../trait/index.ts";
import type { ShortcutText } from "@destack/locale";
import { type MainActionsOptions, Action, defineAction } from "./action.ts";
import { ActionCall } from "./call.ts";
import { type ActionKeybindingDefinition, Keybinding } from "./keybinding.ts";
import { Place } from "./place.ts";
import { ActionDescription } from "./description.ts";
import { ActionContext, Template } from "./template.ts";
import {
    creating,
    current,
    definePlaceKey,
    installation,
    me,
    type ObjectInput,
    picked,
    type PlaceValue,
    selected,
    selectedObjects,
    space,
    Variable,
    type VariableInput,
    type VariablesOf,
} from "./variable.ts";
import type { CallInput } from "../method/index.ts";
import type { ConditionOf } from "../query/index.ts";
import { definePackage } from "./package.ts";
import {
    archivable,
    controlled,
    nested,
    orderable,
    presentable,
    shareable,
    tagging,
    templated,
    trashable,
} from "../index.ts";

/** The declaring package. */
const notes = PackageVersion.parse({
    id: PackageId.parse("package-019f7480-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
});

/** The person the actions run for, at noon on the first of January 2026 in UTC. */
const PERSON: ActionContext & { readonly subject: ObjectReference } = {
    subject: principal.user.reference(
        Scope.universe.id,
        "user-019f7480-0000-7000-8000-000000000002",
    ),
    scope: "device-1",
    installation: undefined,
    moment: { now: 1_767_268_800_000, timeZone: "UTC" },
};

/** The refusal of an action reading the person while nobody is signed in. */
const UNAUTHENTICATED = [
    "UNAUTHORIZED",
    "CALLER_UNAUTHENTICATED",
    "authentication required: variable 'me' has no person signed in",
];

/** The notes of a space, which open, mark, archive and purge. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: device,
        fields: {
            title: field.string(schema.string()),
            status: field.enum(["open", "done"]).default("open"),
            priority: field.integer().default(0),
        },
        access: {
            permissions: { read: none(), write: none(), create: none() },
        },
    },
    (method) => ({
        create: method.create({ fields: ["title"] }),
        open: method.mutation({ title: t`Open`, permission: "read" }),
        mark: method.update({ fields: ["status", "priority"] }),
        delete: method.delete(),
        restore: method.mutation({
            title: t`Restore`,
            permission: "read",
            visibility: "installation",
        }),
        purge: method.mutation({ title: t`Purge`, permission: "read", visibility: "package" }),
    }),
);

/** The marks of a device, each at a target, found by it when dropped. */
const marker = defineObject(
    {
        name: "marker",
        plural: "markers",
        title: t`${plural(argument("count"), { one: "marker", other: "markers" })}`,
        scope: device,
        fields: { target: field.string(schema.string()) },
        constraints: { once: { kind: "unique", on: ["target"] } },
        access: {
            permissions: { read: none(), write: none(), create: none() },
        },
    },
    (method) => ({
        aim: method.update({ fields: ["target"] }),
        drop: method.delete({ key: ["target"] }),
    }),
);

/** The drafts of a device, which delete to a trash for 30 days. */
const draft = defineObject({
    name: "draft",
    plural: "drafts",
    title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
    scope: device,
    fields: { title: field.string(schema.string()) },
    access: {
        permissions: { write: none() },
    },
    traits: [trashable({ by: "write" })],
});

/** The jobs of a device, which a controller removes once deleted. */
const job = defineObject(
    {
        name: "job",
        plural: "jobs",
        title: t`${plural(argument("count"), { one: "job", other: "jobs" })}`,
        scope: device,
        fields: { title: field.string(schema.string()) },
        access: {
            permissions: { delete: none() },
        },
        traits: [controlled()],
    },
    (method) => ({ delete: method.delete() }),
);

/** The tasks of a device, stored locally, which an action marks. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: device,
        storage: "local",
        fields: { status: field.enum(["open", "done"]) },
        access: {
            permissions: { create: none(), write: none() },
        },
    },
    (method) => ({
        create: method.create({ fields: ["status"] }),
        mark: method.update({ fields: ["status"] }),
    }),
);

test("roundtrip action descriptions", () => {
    // declare an action marking open notes done, one creating notes by a title and one a view handles
    const owner = { package: notes };
    const done = defineAction(
        {
            name: "note.markDone",
            title: t`Mark Done`,
            icon: "check",
            description: t`Close the selected open notes.`,
            summary: t`Mark ${argument("notes")} done`,
            category: t`Note`,
            keywords: t`complete, finish`,
            input: { notes: selected(note, { status: "open" }) },
            call: (variables) => variables.notes.prepare("mark", { status: "done" }),
        },
        owner,
    );
    const create = defineAction(
        {
            name: "note.newNote",
            title: t`New Note`,
            icon: "plus",
            keybinding: "mod+n",
            input: {
                title: field
                    .string(schema.string())
                    .labeled(t`title`, "type")
                    .described(t`The note's heading.`),
            },
            call: ({ title }) => note.prepare("create", { title }),
        },
        owner,
    );
    const pin = defineAction(
        {
            name: "pin",
            title: t`Pin`,
            icon: "pin",
            keybinding: { key: ["mod+p", "plus"], mac: "mod+backspace" },
            focus: "any",
        },
        owner,
    );

    // describe each, then read each back from its description
    const described = [done, create, pin].map((action) => action.describe());
    const reread = described.map((each) => Action.of(each.name, each, () => note).describe());

    // expect the calls, the inputs, the keys and the focus, the same once read back
    const called = { packageId: note.package.id, type: "note" };
    expect({ described, read: reread }).toEqual({
        described: [
            {
                package: notes,
                name: "note.markDone",
                title: t`Mark Done`,
                icon: "check",
                description: t`Close the selected open notes.`,
                summary: t`Mark ${argument("notes")} done`,
                category: t`Note`,
                keywords: t`complete, finish`,
                focus: "page",
                call: {
                    ...called,
                    method: "mark",
                    input: { status: "done" },
                    target: "notes",
                    inputs: [
                        {
                            name: "notes",
                            label: note.title,
                            presence: "required",
                            kind: "object",
                            types: [note.typeReference],
                            source: "selected",
                            where: { status: "open" },
                        },
                    ],
                },
            },
            {
                package: notes,
                name: "note.newNote",
                title: t`New Note`,
                icon: "plus",
                keybindings: [
                    {
                        action: { packageId: notes.id, name: "note.newNote" },
                        key: ["mod+n"],
                        mac: ["mod+n"],
                        input: {},
                        focus: "page",
                    },
                ],
                focus: "page",
                call: {
                    ...called,
                    method: "create",
                    input: { title: { placeholder: "title" } },
                    inputs: [
                        {
                            name: "title",
                            label: t`title`,
                            presence: "required",
                            kind: "text",
                            form: "plain",
                            icon: "type",
                            description: t`The note's heading.`,
                        },
                    ],
                },
            },
            {
                package: notes,
                name: "pin",
                title: t`Pin`,
                icon: "pin",
                keybindings: [
                    {
                        action: { packageId: notes.id, name: "pin" },
                        key: ["mod+p", "plus"],
                        mac: ["mod+backspace"],
                        input: {},
                        focus: "any",
                    },
                ],
                focus: "any",
            },
        ],
        read: described,
    });
});

test("bind keys to input values", () => {
    // declare an action whose keys pick a level each
    const turn = defineAction(
        {
            name: "turn",
            title: t`Turn into`,
            icon: "circle",
            input: { level: schema.enum(["text", "heading"]) },
            keybinding: [
                { keys: "mod+alt+0", input: { level: "text" } },
                { keys: { key: "ctrl+alt+1", mac: "mod+alt+1" }, input: { level: "heading" } },
            ],
            focus: "any",
        },
        { package: notes },
    );

    // describe it, read it back, and write the names a person's keys are stored under
    const described = turn.describe();
    const reread = Action.of(described.name, described, () => note).describe();
    const reference = `${notes.id}/turn` as const;
    const keys = turn.keybindings.map(({ input }) => Keybinding.key(reference, input));

    expect({ keybindings: described.keybindings, isSame: reread, keys }).toEqual({
        keybindings: [
            {
                action: turn.reference,
                key: ["mod+alt+0"],
                mac: ["mod+alt+0"],
                input: { level: "text" },
                focus: "any",
            },
            {
                action: turn.reference,
                key: ["ctrl+alt+1"],
                mac: ["mod+alt+1"],
                input: { level: "heading" },
                focus: "any",
            },
        ],
        isSame: described,
        keys: [`${notes.id}/turn {"level":"text"}`, `${notes.id}/turn {"level":"heading"}`],
    });
});

test("type action calls", () => {
    // expect a variable only where the method's input takes its value
    type Title = VariableInput<CallInput<typeof note, "create">>["title"];
    expectTypeOf<Variable<string>>().toExtend<Title>();
    expectTypeOf<Variable<number>>().not.toExtend<Title>();
    expectTypeOf<Parameters<typeof note.prepare<typeof note, "create">>[1]>().not.toHaveProperty(
        "titel",
    );

    // expect the fields of an input's object, and keys checked against the keybinding syntax
    type Fields = VariablesOf<{ note: ObjectInput<typeof note> }>["note"];
    expectTypeOf<Fields["title"]>().toEqualTypeOf<Variable<string>>();
    expectTypeOf<ShortcutText<"mod+shift+k">>().toEqualTypeOf<"mod+shift+k">();
    expectTypeOf<ShortcutText<"hyper+x">>().toBeNever();
    expectTypeOf<ShortcutText<"mod+">>().toBeNever();
    expectTypeOf<"hyper+x">().not.toExtend<ActionKeybindingDefinition<"hyper+x">>();
});

test("find a type's creation", () => {
    // declare a titled creation under its own name, an untitled one, and one only installations call
    const shape = {
        title: t`${plural(argument("count"), { one: "term", other: "terms" })}`,
        scope: device,
        fields: { title: field.string(schema.string()) },
    };
    const titled = defineObject({ name: "term", plural: "terms", ...shape }, (method) => ({
        define: method.create({ title: t`Make a term` }),
    }));
    const untitled = defineObject({ name: "plain", plural: "plains", ...shape }, (method) => ({
        create: method.create(),
    }));
    const hidden = defineObject({ name: "hidden", plural: "hiddens", ...shape }, (method) => ({
        create: method.create({ title: t`Make one`, visibility: "installation" }),
    }));

    // offer the titled creation by its own name, and none for the others
    expect(titled.creation()?.name).toBe(Action.nameOf(titled, "define"));
    expect(untitled.creation()).toBeUndefined();
    expect(hidden.creation()).toBeUndefined();
});

test("find a type's movement", () => {
    // declare a type its ordering moves, and one without a move
    const shape = {
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: device,
        fields: { title: field.string(schema.string()) },
    };
    const ordered = defineObject(
        { name: "card", plural: "cards", ...shape, traits: [orderable({ move: "write" })] },
        () => ({}),
    );
    const plain = defineObject({ name: "plain", plural: "plains", ...shape }, (method) => ({
        update: method.update(),
    }));

    // offer the ordering's move, else the update of the given fields
    expect(ordered.movement()?.name).toBe(Action.nameOf(ordered, "move"));
    expect(plain.movement()).toBeUndefined();
    expect(plain.movement(["title"])?.name).toBe(Action.nameOf(plain, "update"));
});

test("find the update taking several inputs", () => {
    // declare one update of the title alone, and one of the title and the due date
    const shape = {
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: device,
        fields: {
            title: field.string(schema.string()).labeled(t`title`),
            due: field
                .date()
                .optional()
                .labeled(t`due`),
        },
    };
    const card = defineObject({ name: "card", plural: "cards", ...shape }, (method) => ({
        rename: method.update({ fields: ["title"] }),
        plan: method.update({ fields: ["title", "due"] }),
    }));

    // take the first update with every input, and none where no update takes them all
    expect({
        title: card.updater(["title"])?.name,
        both: card.updater(["title", "due"])?.name,
        none: card.updater(["title", "missing"]),
    }).toEqual({
        title: Action.nameOf(card, "rename"),
        both: Action.nameOf(card, "plan"),
        none: undefined,
    });
});

test("give places what objects start with", () => {
    // give an issue's start, then a start of a type known only as some type
    const known = new Place().with(creating(issue), () => ({ status: "doing" }));
    const any = new Place().with(creating<ObjectType>(issue), () => ({}));

    // take a status the issue has, and refuse one it lacks
    type Start =
        ReturnType<typeof creating<typeof issue>> extends PlaceValue<infer Value> ? Value : never;
    type Given = ReturnType<Parameters<typeof known.with<Start>>[1]>;
    expectTypeOf<{ readonly status: "doing" }>().toExtend<Given>();
    expectTypeOf<{ readonly status: "lost" }>().not.toExtend<Given>();

    expect([creating(issue).read([known]), creating(issue).read([any])]).toEqual([
        { status: "doing" },
        {},
    ]);
});

/** Read what a method's own action acts on, its inputs and whether it removes for good. */
function read(object: ObjectType, method: string) {
    const call = ActionCall.of(object, method);

    return [call.target, call.inputs.map(({ name }) => name), call.isDestructive];
}

test("read a method's action inputs", () => {
    // expect each on the selected objects but the create, the deletes without a trash for good
    expect([
        read(note, "mark"),
        read(note, "create"),
        read(note, "delete"),
        read(draft, "delete"),
        read(job, "delete"),
    ]).toEqual([
        ["id", ["id", "status", "priority", "labels"], false],
        [undefined, ["title", "labels"], false],
        ["id", ["id"], true],
        ["id", ["id"], false],
        ["id", ["id"], true],
    ]);
});

test("separate the selection from a target field", () => {
    // expect the selection under id, none for a keyed method
    expect([read(marker, "aim"), read(marker, "drop")]).toEqual([
        ["id", ["id", "target", "labels"], false],
        [undefined, ["target"], false],
    ]);
});

test("tell an action that runs without a selection", () => {
    // declare actions on the selected notes, on the current note, on a picked note, and on nothing
    const mark = note.action("mark");
    const open = defineAction(
        {
            name: "note.open",
            title: t`Open`,
            icon: "arrow-up-right",
            input: { note: current(note) },
        },
        { package: notes },
    );
    const move = defineAction(
        { name: "note.move", title: t`Move`, icon: "move", input: { note: picked(note) } },
        { package: notes },
    );
    const pin = defineAction({ name: "pin", title: t`Pin`, icon: "pin" }, { package: notes });

    // run standalone only where no selected or current object is required
    expect([mark, open, move, pin].map((action) => action.isStandalone())).toEqual([
        false,
        false,
        true,
        true,
    ]);
});

test("give an action its targets", () => {
    // declare actions on the selected notes, on the current note, and on nothing
    const mark = note.action("mark");
    const open = defineAction(
        {
            name: "note.open",
            title: t`Open`,
            icon: "arrow-up-right",
            input: { note: current(note) },
        },
        { package: notes },
    );
    const pin = defineAction({ name: "pin", title: t`Pin`, icon: "pin" }, { package: notes });
    const target = note.policy.reference("device-1", "note-1");

    // expect a list for selected objects, one for the current object, else a refusal
    expect([mark.on([target]), open.on([target])]).toEqual([{ id: [target] }, { note: target }]);
    expect(() => open.on([target, target])).toThrow(
        new TypeError("'note.open' takes one target: got 2"),
    );
    expect(() => pin.on([target])).toThrow(new TypeError("'the target of pin' is missing"));
});

test("query and call targets", async () => {
    // store a device's tasks locally, one open and one done
    const environment = testSimulation().environment("device");
    const database = await connectBunSqlite(":memory:", [], { environment });
    onTestFinished(() => database.close());
    const owner = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", environment),
    );
    await DeviceReplica.migrate(database, owner.id, { task });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { task },
        scope: owner.id,
        caller: owner,
        device: owner,
        remote: ObjectRemote.local(() => new TypeError("local tasks call no server")),
    });
    onTestFinished(() => client.$close());
    const open = await client.task.create({ status: "open" }).predicted;
    const done = await client.task.create({ status: "done" }).predicted;

    // mark the open task done through an action, reading where it applies before and after
    const markDone = defineAction(
        {
            name: "task.markDone",
            title: t`Mark Done`,
            icon: "circle",
            input: { tasks: selected(task, { status: "open" }) },
            call: ({ tasks }) => tasks.prepare("mark", { status: "done" }),
        },
        { package: notes },
    );
    const call = present(markDone.call, "the action's call");
    const applies = async (id: string) =>
        (await client.$collection(call.object).findFirst(call.query([id]))) !== undefined;
    const before = [await applies(open.id), await applies(done.id)];
    const target = task.policy.reference(owner.id, open.id);
    await client.$perform(markDone, { values: { tasks: target } });

    // expect the query of the method's permission, applying to the open task until it is done
    expect({
        query: call.query([open.id]),
        before,
        after: await applies(open.id),
    }).toEqual({
        query: {
            where: { AND: [{ id: { in: [open.id] } }, { status: "open" }] },
            permission: "write",
        },
        before: [true, false],
        after: false,
    });
});

test("refuse invalid calls and keys", async () => {
    // declare a call reading another action's input, and read back an action on keys the compiler cannot check
    const owner = { package: notes };
    const open = defineAction(
        {
            name: "note.openNote",
            title: t`Open`,
            icon: "circle",
            input: { notes: selected(note) },
            call: (variables) => variables.notes.prepare("open", {}),
        },
        owner,
    );
    const refused = [
        await refusal(() =>
            defineAction(
                {
                    name: "note.newNote",
                    title: t`New Note`,
                    icon: "circle",
                    call: () => note.prepare("create", { title: new Variable<string>("title") }),
                },
                owner,
            ),
        ),
        await refusal(() =>
            Action.of(
                "open-note",
                {
                    ...open.describe(),
                    keybindings: [
                        {
                            action: open.reference,
                            key: ["o"],
                            mac: ["hyper+o"],
                            input: {},
                            focus: "page",
                        },
                    ],
                },
                () => note,
            ),
        ),
        await refusal(() =>
            defineAction(
                {
                    name: "pin",
                    title: t`Pin`,
                    icon: "circle",
                    keybinding: [{ keys: "mod+p", input: { place: "top" } }],
                },
                owner,
            ),
        ),
        await refusal(() =>
            defineAction(
                {
                    name: "note.addNote",
                    title: t`Add`,
                    icon: "circle",
                    call: () => note.prepare("create", { title: "New" }),
                    requires: note.action("create"),
                },
                owner,
            ),
        ),
    ];

    // expect each refused: the calls by a variable and a second permission, the keys by syntax and input
    expect(refused).toEqual([
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "action 'note.newNote' is invalid: unknown call input 'title'",
        ],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "key combinations 'o', 'hyper+o' of action 'open-note' are invalid: reserved by editors",
        ],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "key combinations 'mod+p' of action 'pin' are invalid: no input 'place'",
        ],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "action 'note.addNote' is invalid: requires 'note.create' beside its call",
        ],
    ]);
});

test("list a package's actions", async () => {
    // declare actions on tasks, on notes and one named as the tasks' mark method
    const owner = { package: task.package };
    const markDone = defineAction(
        {
            name: "task.markDone",
            title: t`Mark Done`,
            icon: "circle",
            input: { tasks: selected(task) },
            call: ({ tasks }) => tasks.prepare("mark", { status: "done" }),
        },
        owner,
    );
    const foreign = defineAction(
        {
            name: "note.finish",
            title: t`Finish`,
            icon: "circle",
            input: { notes: selected(note) },
            call: (variables) => variables.notes.prepare("mark", { status: "done" }),
        },
        owner,
    );
    const named = await refusal(() =>
        defineAction(
            {
                name: "task.mark",
                title: t`Mark`,
                icon: "circle",
                call: () => task.prepare("create", { status: "done" }),
            },
            owner,
        ),
    );
    const bare = await refusal(() =>
        defineAction(
            {
                name: "finish",
                title: t`Finish`,
                icon: "circle",
                input: { tasks: selected(task) },
                call: ({ tasks }) => tasks.prepare("mark", { status: "done" }),
            },
            owner,
        ),
    );

    // list both on a package serving the tasks alone
    const handle = definePackage(
        {
            ...testIdentity,
            objects: [task],
            actions: [markDone, foreign],
        },
        owner,
    );

    // expect both listed, and the bad names refused
    expect({ listed: Object.keys(handle.actions), refused: [named, bare] }).toEqual({
        listed: ["task.markDone", "note.finish"],
        refused: [
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                "action 'task.mark' is invalid: calls 'create', but has the name of method 'mark'",
            ],
            [
                "BAD_REQUEST",
                "DEFINITION_INVALID",
                "action 'finish' is invalid: calls 'task', so its name starts with 'task.'",
            ],
        ],
    });
});

test("offer available actions", () => {
    // define tickets moving from todo through started to done, with an edit, a delete and a ping
    const ticket = defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
            scope: device,
            fields: {
                title: field.string(schema.string()).labeled(t`title`),
                state: field.state({
                    initial: "todo",
                    final: ["done"],
                    transitions: {
                        start: { from: ["todo"], to: "started", permission: "write" },
                        finish: { from: ["started"], to: "done", permission: "write" },
                    },
                }),
            },
            access: { permissions: { read: none(), write: none() } },
        },
        (method) => ({
            edit: method.update({ fields: ["title"] }),
            delete: method.delete(),
            ping: method.mutation({ title: t`Ping`, permission: "read" }),
            sync: method.mutation({ title: t`Sync`, permission: "read", visibility: "package" }),
        }),
    );

    // escalate a ticket still to do through its ping
    const escalate = defineAction(
        {
            name: "ticket.escalate",
            title: t`Escalate`,
            icon: "circle",
            input: { tickets: selected(ticket, { state: "todo" }) },
            call: ({ tickets }) => tickets.prepare("ping", {}),
        },
        { package: notes },
    );
    const todo = { id: "ticket-1", title: "Write", state: "todo" };
    const started = { id: "ticket-2", title: "Ship", state: "started" };
    const names = (rows: readonly (typeof todo)[]) =>
        ticket
            .actions(rows, [escalate], {
                subject: undefined,
                scope: "space-1",
                installation: undefined,
                moment: { now: 0, timeZone: "UTC" },
            })
            .map((each) => each.name);

    expect({
        todo: names([todo]),
        started: names([started]),
        both: names([todo, started]),
    }).toEqual({
        todo: ["ticket.escalate", "ticket.delete", "ticket.start", "ticket.setTitle"],
        started: ["ticket.delete", "ticket.finish", "ticket.setTitle"],
        both: ["ticket.delete"],
    });
});

/** The projects of a device. */
const project = defineObject({
    name: "project",
    plural: "projects",
    title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
    scope: device,
    fields: { title: field.string(schema.string()) },
    access: { permissions: { write: none() } },
});

/** The folders of a device, nested under each other. */
const folder = defineObject(
    {
        name: "folder",
        plural: "folders",
        title: t`${plural(argument("count"), { one: "folder", other: "folders" })}`,
        scope: device,
        fields: { title: field.string(schema.string()).labeled(t`title`) },
        access: { permissions: { write: none() } },
        traits: [nested({ in: "self", optional: true, add: "write" })],
    },
    (method) => ({ create: method.create({ title: t`New folder` }) }),
);

/** The issues of a device, each in a project. */
const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
        scope: device,
        fields: {
            title: field.string(schema.string()).labeled(t`title`),
            status: field
                .enum(["todo", "doing", "done"])
                .default("todo")
                .labeled(t`status`, "contrast"),
            assignee: field
                .subject(principal.user)
                .optional()
                .labeled(t`assignee`),
            project: field
                .reference(project, { delete: "keep" })
                .optional()
                .labeled(t`project`),
            dueAt: field
                .time()
                .optional()
                .labeled(t`due`),
        },
        access: { permissions: { create: none(), write: none() } },
    },
    (method) => ({
        create: method.create({
            fields: ["title", "status", "assignee", "project", "dueAt"],
            title: t`New issue`,
        }),
        edit: method.update({
            fields: ["title", "status", "assignee", "project", "dueAt"],
        }),
    }),
);

/** Find a type of this file by its reference, as a runner finds its served types. */
function typeOf(reference: ObjectTypeReference): ObjectType {
    const types: readonly ObjectType[] = [
        note,
        draft,
        job,
        task,
        project,
        folder,
        issue,
        review,
        team,
    ];

    return present(
        types.find((type) => type.isTypeOf(reference)),
        `the type ${reference.type}`,
    );
}

/** Write the calls of an action on values for the person, reading each object's row from some. */
function invoked(
    action: Action,
    values: JsonObject,
    rows: readonly (JsonObject & { readonly id: string })[] = [],
    context: ActionContext = PERSON,
) {
    return present(action.call, "the action's call").calls(
        { values },
        {
            context,
            typeOf,
            read: async (_type, references) =>
                rows.filter((row) => references.some(({ id }) => id === row.id)),
        },
    );
}

/** The identifiers of two issues. */
const ISSUES = [
    "issue-019f7480-0000-7000-8000-000000000003",
    "issue-019f7480-0000-7000-8000-000000000004",
] as const;

test("read context values", async () => {
    // take an issue oneself due in a day, and add one under another in its project
    const owner = { package: notes };
    const take = defineAction(
        {
            name: "issue.take",
            title: t`Assign to me`,
            icon: "circle",
            input: { issues: selected(issue) },
            call: ({ issues }) =>
                issues.prepare("edit", { assignee: me, dueAt: now.plus({ days: 1 }) }),
        },
        owner,
    );
    const add = defineAction(
        {
            name: "issue.addSimilar",
            title: t`New similar issue`,
            icon: "circle",
            input: {
                similar: current(issue),
                title: field.string(schema.string()).labeled(t`title`),
                due: field
                    .time()
                    .labeled(t`due`)
                    .optional(),
            },
            call: ({ similar, title, due }) =>
                issue.prepare("create", {
                    title,
                    dueAt: due,
                    project: similar.project,
                    assignee: similar.assignee,
                }),
        },
        owner,
    );
    const one = issue.policy.reference("device-1", ISSUES[0]);
    const two = issue.policy.reference("device-2", ISSUES[1]);
    const listed = project.policy.reference("device-1", "project-1");
    const row = { id: ISSUES[0], project: listed, assignee: PERSON.subject };

    expect({
        take: await invoked(take, { issues: [one, two] }),
        add: await invoked(add, { similar: one, title: "Write" }, [row]),
    }).toEqual({
        // one call for each target, in its own scope
        take: ISSUES.map((id, index) => ({
            scope: `device-${index + 1}`,
            input: { id, assignee: PERSON.subject, dueAt: 1_767_355_200_000 },
        })),
        // the optional due date left out
        add: [
            {
                scope: undefined,
                input: { title: "Write", project: listed, assignee: PERSON.subject },
            },
        ],
    });
});

/** The reviews of a device, each by a person stored by their identifier. */
const review = defineObject(
    {
        name: "review",
        plural: "reviews",
        title: t`${plural(argument("count"), { one: "review", other: "reviews" })}`,
        scope: device,
        fields: { reviewer: field.reference(principal.user).optional() },
        access: { permissions: { write: none() } },
    },
    (method) => ({ edit: method.update({ fields: ["reviewer"] }) }),
);

test("give the person", async () => {
    // take a review oneself
    const taken = defineAction(
        {
            name: "review.reviewMyself",
            title: t`Review myself`,
            icon: "circle",
            input: { reviews: selected(review) },
            call: ({ reviews }) => reviews.prepare("edit", { reviewer: me }),
        },
        { package: notes },
    );
    const values = { reviews: review.policy.reference("device-1", "review-1") };

    expect(await invoked(taken, values)).toEqual([
        { scope: "device-1", input: { id: "review-1", reviewer: PERSON.subject } },
    ]);
    expect(
        await refusal(() => invoked(taken, values, [], { ...PERSON, subject: undefined })),
    ).toEqual(UNAUTHENTICATED);
});

test("find one's own", async () => {
    // find the reviews of the person, as a view's condition finds them
    const where: ConditionOf<typeof review, typeof review> = { reviewer: { id: me.id } };

    expect(ActionContext.bind(where, PERSON)).toEqual({ reviewer: { id: PERSON.subject.id } });

    // decide it on reviews as clients read them, each reviewer a whole reference
    const other = { ...PERSON.subject, id: "user-019f7480-0000-7000-8000-000000000003" };
    const reviews = [PERSON.subject, other, null].map((reviewer) => ({ id: "review-1", reviewer }));
    expect(reviews.map((row) => ActionContext.matches(where, review, row, PERSON))).toEqual([
        true,
        false,
        false,
    ]);
    expect(
        await refusal(() => ActionContext.bind(where, { ...PERSON, subject: undefined })),
    ).toEqual(UNAUTHENTICATED);
});

test("read selection and creation", () => {
    // select issues and projects in a list, inside a page of one issue
    const [one, two] = ["issue-1", "issue-2"].map((id) => issue.reference("device-1", id));
    const atlas = project.reference("device-1", "project-1");
    const first = present(one, "an issue");
    const second = present(two, "an issue");
    const page = Place.current(first).with(creating(issue), () => ({
        status: "todo",
        title: "Plan",
    }));
    const list = Place.selected([second, atlas]).with(creating(issue), () => ({ status: "doing" }));

    expect({
        selection: Place.selection([list, page]),
        issues: [
            selected(issue).read([list, page]),
            selected(issue).read([page]),
            selected(issue).read([]),
        ],
        creating: creating(issue).read([list, page]),
    }).toEqual({
        selection: [second, atlas],
        issues: [[second], [first], []],
        creating: { status: "doing", title: "Plan" },
    });
});

test("read the object of the nearest place with any", () => {
    // give one issue at an inner place, another at an outer one, and both at a third
    const [one, two] = ["issue-1", "issue-2"].map((id) => issue.reference("device-1", id));
    const first = present(one, "an issue");
    const second = present(two, "an issue");
    const inner = Place.current(first);
    const outer = Place.selected([second]);
    const several = Place.selected([first, second]);

    // read the nearest, and none among several
    expect([
        Place.one([inner, outer]),
        Place.one([new Place(), outer, inner]),
        Place.one([several, inner]),
        Place.one([new Place()]),
    ]).toEqual([first, second, undefined, undefined]);
});

/** Fill an action from places, reading what it still asks as each input's name and kind. */
function filled(action: Action, places: readonly Place[], given: JsonObject = {}) {
    const { values, initial, asked } = present(action.call, "the action's call").resolve(
        places,
        given,
    );

    return { values, initial, asked: asked.map((each) => [each.name, each.type.kind]) };
}

test("fill from places", () => {
    // a project's page with a board column, two selected issues and one alone
    const scope = "device-1";
    const atlas = project.policy.reference(scope, "project-1");
    const [one, two, three] = ["issue-1", "issue-2", "issue-3"].map((id) =>
        issue.policy.reference(scope, id),
    );
    const page = new Place().with(current(project), () => atlas);
    const column = new Place().with(creating(issue), () => ({ status: "doing" }));
    const single = new Place().with(current(issue), () => present(one, "an issue"));
    const several = new Place().with(selected(issue), () => [
        present(two, "an issue"),
        present(three, "an issue"),
    ]);

    // move issues to a picked project, add one under another, and add one to the page's project
    const owner = { package: notes };
    const move = defineAction(
        {
            name: "issue.move",
            title: t`Move to project…`,
            icon: "circle",
            summary: t`Move ${argument("issues")} to ${argument("project")}`,
            input: { issues: selected(issue), project: picked(project) },
            call: (variables) => variables.issues.prepare("edit", { project: variables.project }),
        },
        owner,
    );
    const addUnder = defineAction(
        {
            name: "issue.addUnder",
            title: t`New similar issue`,
            icon: "circle",
            input: { similar: current(issue), title: field.string(schema.string()) },
            call: ({ similar, title }) =>
                issue.prepare("create", { title, project: similar.project }),
        },
        owner,
    );
    const add = defineAction(
        {
            name: "issue.add",
            title: t`New issue`,
            icon: "circle",
            input: {
                project: current(project).optional(),
                status: field.enum(["todo", "doing", "done"]).default("todo"),
                title: field.string(schema.string()),
            },
            call: (variables) =>
                issue.prepare("create", {
                    title: variables.title,
                    status: variables.status,
                    project: variables.project,
                }),
        },
        owner,
    );

    // fill the issues' own edit, a method's
    const { asked: offered } = ActionCall.of(issue, "edit").resolve([single], {});
    expect({
        moveOne: filled(move, [single, column, page]),
        moveSelection: filled(move, [several, single, page]),
        moveNowhere: filled(move, [page]),
        moveGiven: filled(move, [], { issues: [one ?? null], project: atlas }),
        addUnderOne: filled(addUnder, [single, page]),
        addUnderSelection: filled(addUnder, [several, page]),
        addInColumn: filled(add, [column, page]),
        addNowhere: filled(add, []),
        addGiven: filled(add, [column, page], { title: "Write", status: "done" }),
        editOne: offered.map(({ name }) => name),
    }).toEqual({
        // act on the nearest issues, asking for the project on its own page too
        moveOne: { values: { issues: [one] }, initial: {}, asked: [["project", "object"]] },
        moveSelection: {
            values: { issues: [two, three] },
            initial: {},
            asked: [["project", "object"]],
        },
        moveNowhere: {
            values: {},
            initial: {},
            asked: [
                ["issues", "object"],
                ["project", "object"],
            ],
        },
        moveGiven: { values: { issues: [one], project: atlas }, initial: {}, asked: [] },
        // take the one issue around, none of several
        addUnderOne: { values: { similar: one }, initial: {}, asked: [["title", "text"]] },
        addUnderSelection: {
            values: {},
            initial: {},
            asked: [
                ["similar", "object"],
                ["title", "text"],
            ],
        },
        // start an issue as its column and page do
        addInColumn: {
            values: { project: atlas, status: "doing" },
            initial: {},
            asked: [["title", "text"]],
        },
        // take the status's default where nothing gives one
        addNowhere: { values: { status: "todo" }, initial: {}, asked: [["title", "text"]] },
        addGiven: {
            values: { project: atlas, status: "done", title: "Write" },
            initial: {},
            asked: [],
        },
        // offer every field a person can give of a method's own edit
        editOne: ["title", "status", "assignee", "project", "dueAt"],
    });
});

test("label method inputs", () => {
    expect(
        ActionCall.of(issue, "edit").inputs.map((each) => [each.name, each.label, each.type.kind]),
    ).toEqual([
        ["id", issue.title, "object"],
        ["title", t`title`, "text"],
        ["status", t`status`, "choice"],
        ["assignee", t`assignee`, "person"],
        ["project", t`project`, "object"],
        ["dueAt", t`due`, "time"],
        ["labels", undefined, "json"],
    ]);
});

test("create from the place", () => {
    // a project's page, with a column that starts issues as doing
    const atlas = project.policy.reference("device-1", "project-1");
    const page = new Place().with(current(project), () => atlas);
    const column = new Place().with(creating(issue), () => ({ status: "doing" }));
    const create = issue.action("create");
    const inFolder = new Place().with(current(folder), () =>
        folder.policy.reference("device-1", "folder-1"),
    );

    expect({
        name: create.name,
        isCreation: create.call?.isCreation,
        isEditCreation: ActionCall.of(issue, "edit").isCreation,
        inPage: filled(create, [column, page]),
        nowhere: filled(create, []),
        inFolder: filled(folder.action("create"), [inFolder]),
    }).toEqual({
        name: "issue.create",
        isCreation: true,
        isEditCreation: false,
        // start the issue in the page's project, as the column starts it
        inPage: {
            values: { project: atlas, status: "doing" },
            initial: {},
            asked: [
                ["title", "text"],
                ["assignee", "person"],
                ["dueAt", "time"],
            ],
        },
        nowhere: {
            values: {},
            initial: {},
            asked: [
                ["title", "text"],
                ["status", "choice"],
                ["assignee", "person"],
                ["project", "object"],
                ["dueAt", "time"],
            ],
        },
        // start a folder beside the folder the person is at, asking for its parent
        inFolder: {
            values: {},
            initial: {},
            asked: [
                ["parent", "object"],
                ["title", "text"],
            ],
        },
    });
});

/** The teams of a device, each with a name, as variables are read by. */
const team = defineObject(
    {
        name: "team",
        plural: "teams",
        title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
        scope: device,
        fields: {
            name: field.string(schema.string()).labeled(t`name`),
            status: field
                .enum(["open", "closed"])
                .default("open")
                .labeled(t`status`, "contrast"),
        },
        access: { permissions: { create: none(), write: none() } },
    },
    (method) => ({
        create: method.create(),
        edit: method.update(),
    }),
);

test("offer field setters", () => {
    // read the action setting a team's status
    const action = present(
        team.actions([{ id: "team-1" }], [], PERSON).find(({ name }) => name === "team.setStatus"),
        "the action setting a team's status",
    );

    expect({
        title: Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }).render(action.title),
        inputs: action.inputs.map(({ name, type, presence }) => [name, type.kind, presence]),
        icon: action.icon,
        method: action.call?.method,
    }).toEqual({
        // read the label isolated from the title around it, as MessageFormat 2 isolates every value
        title: "Change \u2068status\u2069",
        inputs: [
            ["id", "object", "required"],
            ["status", "choice", "required"],
        ],
        // show the field's icon
        icon: "contrast",
        method: "edit",
    });
});

test("rename one object by its title", () => {
    // title a club by one of two text fields
    const club = defineObject(
        {
            name: "club",
            plural: "clubs",
            title: t`${plural(argument("count"), { one: "club", other: "clubs" })}`,
            scope: device,
            fields: {
                title: field.string().labeled(t`title`),
                motto: field.string().labeled(t`motto`),
            },
            access: { permissions: { create: none(), write: none() } },
            traits: [presentable({ title: "title" })],
        },
        (method) => ({ edit: method.update() }),
    );

    // offer it for one club alone
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const offered = (rows: readonly JsonObject[]) =>
        club.actions(rows, [], PERSON).map(({ name, title }) => [name, localization.render(title)]);
    expect([offered([{ id: "club-1" }]), offered([{ id: "club-1" }, { id: "club-2" }])]).toEqual([
        [["club.setTitle", "Rename"]],
        [],
    ]);
});

test("rename an attached file", () => {
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const { name, title } = present(file.rename, "the rename of a file");
    expect([name, localization.render(title)]).toEqual(["file.setName", "Rename"]);
});

test("delete a file by its parent", () => {
    // read the call of a deletion whose key has the identifier and the parent
    const call = present(file.action("delete").call, "the call of a file's deletion");
    const { target, inputs, input } = call.describe();

    // expect the selected files as its only input, each with its own parent
    expect({ target, inputs: inputs.map(({ name }) => name), input }).toEqual({
        target: "id",
        inputs: ["id"],
        input: { parent: { placeholder: "id.parent" } },
    });
});

test("skip the setter of a hidden field", () => {
    // declare a guest with a hidden field
    const guest = defineObject(
        {
            name: "guest",
            plural: "guests",
            title: t`${plural(argument("count"), { one: "guest", other: "guests" })}`,
            scope: device,
            fields: {
                name: field.string(schema.string()).labeled(t`name`),
                isAbsent: field
                    .boolean()
                    .default(false)
                    .labeled(t`absent`)
                    .hidden(),
            },
            access: { permissions: { write: none(), create: none() } },
        },
        (method) => ({ edit: method.update({ fields: ["name", "isAbsent"] }) }),
    );

    expect(guest.setters().map((action) => action.name)).toEqual(["guest.setName"]);
});

test("skip the setter of a relation's last value", () => {
    // declare the sender of the newest letter
    const conversation = defineObject(
        {
            name: "conversation",
            plural: "conversations",
            title: t`${plural(argument("count"), { one: "conversation", other: "conversations" })}`,
            scope: device,
            fields: {
                subject: field.string(schema.string()).labeled(t`subject`),
                sender: field
                    .rollup("last", "letters", { column: "sender", by: "createdAt" })
                    .labeled(t`sender`),
            },
            access: { permissions: { write: none(), create: none() } },
        },
        (method) => ({ edit: method.update() }),
    );

    expect(conversation.setters().map((action) => action.name)).toEqual([
        "conversation.setSubject",
    ]);
});

test("offer the setters of plain values alone", () => {
    // declare a hall with a choice and a structure, each always with a value
    const hall = defineObject(
        {
            name: "hall",
            plural: "halls",
            title: t`${plural(argument("count"), { one: "hall", other: "halls" })}`,
            scope: device,
            fields: {
                size: field
                    .enum(["small", "large"])
                    .default("small")
                    .labeled(t`size`, "box"),
                doors: field
                    .json(schema.array(schema.string()))
                    .default([])
                    .labeled(t`doors`),
            },
            access: { permissions: { write: none(), create: none() } },
        },
        (method) => ({ edit: method.update() }),
    );

    // expect a menu to offer the choice, and both to need a value once they run
    expect({
        offered: hall.actions([{ id: "hall-1" }], [], PERSON).map(({ name }) => name),
        asked: ["size", "doors"].map((name) => hall.setterInput(name)?.isAsked),
    }).toEqual({ offered: ["hall.setSize"], asked: [true, true] });
});

test("read where actions come from", () => {
    // set a field to a picked value, and to a value of its own
    const pick = defineAction({
        name: "team.pickStatus",
        title: t`Pick a status`,
        icon: "circle",
        input: { teams: selected(team), status: team.fields.status },
        call: ({ teams, status }) => teams.prepare("edit", { status }),
    });
    const close = defineAction({
        name: "team.close",
        title: t`Close`,
        icon: "circle",
        input: { teams: selected(team) },
        call: ({ teams }) => teams.prepare("edit", { status: "closed" }),
    });
    const heading = team.setter("name");
    const actions = [pick, close, team.setter("status"), heading];

    // expect the field each sets as picked, and the engine for one the properties leave out
    expect(actions.map((action) => [action.name, action.call?.field, action.origin])).toEqual([
        ["team.pickStatus", "status", "property"],
        ["team.close", undefined, "app"],
        ["team.setStatus", "status", "property"],
        ["team.setName", "name", "engine"],
    ]);
});

test("offer a duration setter", () => {
    // declare a chore whose estimate people set as a length of time
    const chore = defineObject(
        {
            name: "chore",
            plural: "chores",
            title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
            scope: device,
            fields: {
                estimate: field
                    .duration("millisecond")
                    .optional()
                    .labeled(t`estimate`),
            },
            access: { permissions: { write: none(), create: none() } },
        },
        (method) => ({ edit: method.update({ fields: ["estimate"] }) }),
    );
    const action = chore.setter("estimate");

    expect({
        name: action.name,
        inputs: action.inputs.map(({ name, type }) => [name, type.kind]),
    }).toEqual({
        name: "chore.setEstimate",
        inputs: [
            ["id", "object"],
            ["estimate", "duration"],
        ],
    });
});

test("give a method's action its own icon, else its kind's", () => {
    // declare methods of each kind, one with an icon of its own
    const pin = defineObject(
        {
            name: "pin",
            plural: "pins",
            title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
            scope: device,
            fields: { name: field.string(schema.string()) },
            access: { permissions: { write: none(), create: none() } },
        },
        (method) => ({
            create: method.create({ fields: ["name"], title: t`New pin` }),
            delete: method.delete({ title: t`Delete` }),
            stick: method.mutation({ title: t`Stick`, permission: "write" }),
            flag: method.mutation({ title: t`Flag`, icon: "flag", permission: "write" }),
        }),
    );
    const icons = ["create", "delete", "stick", "flag"].map((name) => pin.action(name).icon);

    expect(icons).toEqual(["plus", "trash", undefined, "flag"]);
});

test("offer icon and cover setters", () => {
    // present a board with an image icon, a color and a cover, edited by one update
    const board = defineObject(
        {
            name: "board",
            plural: "boards",
            title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
            scope: device,
            fields: { name: field.string(schema.string()).labeled(t`name`) },
            access: { permissions: { write: none() } },
            traits: [
                presentable({ icon: { accept: ["image/*"] }, color: true, cover: { limits: {} } }),
            ],
        },
        (method) => ({ edit: method.update() }),
    );

    // set the icon and the cover as people set the name and the color
    expect(board.setters().map(({ name }) => name)).toEqual([
        "board.setName",
        "board.setIcon",
        "board.setColor",
        "board.setCover",
    ]);
});

test("clear a cover through its setter", async () => {
    // present a board with a cover
    const board = defineObject(
        {
            name: "board",
            plural: "boards",
            title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
            scope: device,
            fields: { name: field.string(schema.string()).labeled(t`name`) },
            access: { permissions: { write: none() } },
            traits: [presentable({ cover: { limits: {} } })],
        },
        (method) => ({ edit: method.update() }),
    );

    // set the cover of one board to null
    const target = board.policy.reference("device-1", "board-1");
    const calls = await present(board.setter("cover").call, "the setter's call").calls(
        { values: { id: target, cover: null } },
        {
            context: PERSON,
            typeOf: () => board,
            read: async () => [{ id: "board-1", scope: "device-1" }],
        },
    );

    // write the update clearing it
    expect(calls).toEqual([{ scope: "device-1", input: { id: "board-1", cover: null } }]);
});

test("offer setters of a replicated type", () => {
    // replicate the type, whose setters read the same private members as the original's
    const names = (type: typeof issue) => type.setters().map(({ name }) => name);

    expect(names(issue.with({}))).toEqual(names(issue));
});

test("offer input setters", () => {
    // read the setters an issue offers, then each one by the input its update takes
    const offered = issue
        .actions([{ id: "issue-1" }], [], PERSON)
        .filter(({ name }) => name.startsWith("issue.set"))
        .map(({ name }) => name);
    const named = ["status", "project", "assignee"].map((input) => issue.setter(input).name);

    expect([offered, named]).toEqual([
        [
            "issue.setTitle",
            "issue.setStatus",
            "issue.setAssignee",
            "issue.setProject",
            "issue.setDueAt",
        ],
        ["issue.setStatus", "issue.setProject", "issue.setAssignee"],
    ]);
    expect(() => draft.setter("title")).toThrow("field 'title' of 'draft' is read-only");
});

test("skip setters without a menu input", () => {
    // keep the setter of the hours, which a page's own input runs
    const shop = defineObject(
        {
            name: "shop",
            plural: "shops",
            title: t`${plural(argument("count"), { one: "shop", other: "shops" })}`,
            scope: Scope.universe.id,
            fields: {
                title: field.string().labeled(t`title`),
                hours: field
                    .json(Hours)
                    .optional()
                    .labeled(t`hours`),
            },
            access: { permissions: { write: none() } },
        },
        (method) => ({ update: method.update({ permission: "write" }) }),
    );
    const offered = shop.actions([{ id: "shop-1" }], [], PERSON).map(({ name }) => name);
    expect([offered, shop.setter("hours").name]).toEqual([["shop.setTitle"], "shop.setHours"]);
});

test("offer the same setters on a composed type", () => {
    // copy a shop by attaching relationships
    const shop = defineObject(
        {
            name: "shop",
            plural: "shops",
            title: t`${plural(argument("count"), { one: "shop", other: "shops" })}`,
            scope: [principal.space],
            fields: {
                title: field.string().labeled(t`title`),
                motto: field.string().labeled(t`motto`),
                status: field.enum(["open", "closed"]).labeled(t`status`, "contrast"),
            },
            traits: [shareable({ access: "private" })],
        },
        (method) => ({ update: method.update({ fields: ["title", "motto", "status"] }) }),
    );
    const [composed] = ObjectType.compose([shop, relationship]);

    // declare the setters of the first copy
    const offered = (declared: readonly Action[]) =>
        present(composed, "the composed shop")
            .actions([{ id: "shop-1" }], declared, PERSON)
            .map(({ name }) => name)
            .filter((name) => name.startsWith("shop.set"));
    const setters = ["shop.setTitle", "shop.setStatus"];
    expect({
        isCopy: composed !== shop,
        alone: offered([]),
        declared: offered(shop.setters()),
    }).toEqual({ isCopy: true, alone: setters, declared: setters });
});

test("read variables by name", async () => {
    // add a team named after the current one
    const copy = defineAction(
        {
            name: "team.copy",
            title: t`Duplicate`,
            icon: "circle",
            input: { source: current(team) },
            call: ({ source }) => team.prepare("create", { name: source.name }),
        },
        { package: notes },
    );
    const call = present(copy.call, "the action's call");
    const source = team.policy.reference("device-1", "team-1");
    const place = new Place()
        .with(current(team), () => source)
        .with(creating(team), () => ({ status: "closed" }));
    const resolved = call.resolve([place], {});
    const row = { id: "team-1", name: "Atlas" };

    expect({
        resolved,
        calls: await call.calls(resolved, {
            context: PERSON,
            typeOf,
            read: async () => [row],
        }),
    }).toEqual({
        // the column's status kept for the created team, which no input sets
        resolved: { values: { source }, initial: { status: "closed" }, asked: [] },
        calls: [{ scope: undefined, input: { status: "closed", name: "Atlas" } }],
    });
});

test("read the installation an action runs through", () => {
    // read it where an installation runs the action, and refuse it outside one
    const runner = { ...PERSON, installation: "installation-1" };

    expect(ActionContext.read(runner, "installation")).toBe("installation-1");
    expect(() => ActionContext.read(PERSON, "installation")).toThrow(
        "installation is required: variable 'installation' runs outside an installation",
    );
    expect(installation.placeholder).toBe("installation");
});

test("derive removals of actions on children", () => {
    // delete notes, and a stamp under one
    const stamp = defineObject(
        {
            name: "stamp",
            plural: "stamps",
            title: t`${plural(argument("count"), { one: "stamp", other: "stamps" })}`,
            fields: { note: field.text() },
            traits: [nested({ in: "any", add: "write" })],
        },
        (method) => ({
            remove: method.delete({
                key: ["parent", "id"],
                title: t`Remove stamp`,
            }),
        }),
    );
    const paper = defineObject(
        {
            name: "paper",
            plural: "papers",
            title: t`${plural(argument("count"), { one: "paper", other: "papers" })}`,
            fields: {},
            attachments: [stamp.attach({ by: "write" })],
        },
        (method) => ({ delete: method.delete() }),
    );

    // expect the paper to stay in view without its stamp
    const actions = [paper.action("delete"), ...paper.attachers()];
    expect(
        actions.map(({ name, child, isDestructive, isRemoval }) => ({
            name,
            child: child?.name,
            isDestructive,
            isRemoval,
        })),
    ).toEqual([
        { name: "paper.delete", child: undefined, isDestructive: true, isRemoval: true },
        { name: "paper.stamp.remove", child: "stamp", isDestructive: true, isRemoval: false },
    ]);
});

test("roundtrip removal and asks", () => {
    // describe an action a view handles as JSON stores it
    const clear = defineAction(
        {
            name: "clear",
            title: t`Clear`,
            icon: "circle",
            isDestructive: true,
            input: { color: field.enum(["red", "blue"]) },
        },
        { package: notes },
    );
    const stored = ActionDescription.parse(JSON.parse(JSON.stringify(clear.describe())));
    const declared = Action.of("clear", stored, () => team);

    expect([declared.isDestructive, declared.inputs]).toEqual([true, clear.inputs]);
});

test("keep prepared nulls", () => {
    const template = Template.of({ order: ["a", null, new Variable("last")] });

    expect(template.bind({ values: { last: "z" }, rows: new Map(), context: PERSON })).toEqual({
        order: ["a", null, "z"],
    });
});

test("bind item keys on derived actions", () => {
    // list the keys of each derived action of a page that copies and deletes
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            scope: device,
            fields: { title: field.string() },
            access: { permissions: { write: none() } },
        },
        (method) => ({ create: method.create(), copy: method.copy(), delete: method.delete() }),
    );
    const keys = page
        .actions([{ id: "page-1" }], [], PERSON)
        .map(({ name, keybindings }) => [name, keybindings.map(({ key, mac }) => [key, mac])]);

    expect(keys).toEqual([
        ["page.copy", [[["mod+d"], ["mod+d"]]]],
        ["page.delete", [[["delete"], ["backspace", "delete"]]]],
    ]);
});

test("offer saving a templated object as a template", () => {
    // list the actions of a templated page and the inputs each asks for
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            scope: device,
            fields: { title: field.string() },
            access: { permissions: { write: none() } },
            traits: [templated({ by: "write" })],
        },
        (method) => ({ create: method.create(), copy: method.copy() }),
    );
    const actions = page
        .actions([{ id: "page-1" }], [], PERSON)
        .map(({ name, inputs }) => [name, inputs.map((input) => [input.name, input.presence])]);

    // duplicate without asking, ask a template's title, and ask how often to repeat
    expect(actions).toEqual([
        [
            "page.copy",
            [
                ["id", "required"],
                ["title", "default"],
            ],
        ],
        [
            "page.saveTemplate",
            [
                ["id", "required"],
                ["title", "required"],
                ["values", "optional"],
            ],
        ],
        [
            "page.repeat",
            [
                ["id", "required"],
                ["title", "required"],
                ["timing", "required"],
            ],
        ],
    ]);
});

test("offer by object state", () => {
    // list the methods of pages that archive and recover
    const page = defineObject(
        {
            name: "page",
            plural: "pages",
            title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
            scope: device,
            fields: { title: field.string().labeled(t`title`) },
            access: { permissions: { write: none() } },
            traits: [archivable({ by: "write" }), trashable({ by: "write" })],
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const names = (row: JsonObject) =>
        page.actions([{ id: "page-1", ...row }], [], PERSON).map(({ name }) => name);

    expect({
        used: names({}),
        archived: names({ archivedAt: 1 }),
        deleted: names({ deletedAt: 1 }),
        managed: names({ managerInstallationId: "installation-1" }),
        detached: names({ managerInstallationId: "installation-1", detachedAt: 1 }),
    }).toEqual({
        used: ["page.delete", "page.archive", "page.setTitle"],
        archived: ["page.delete", "page.unarchive"],
        deleted: ["page.restore", "page.purge"],
        // leave out what its manager decides
        managed: ["page.archive", "page.detach"],
        detached: ["page.delete", "page.archive", "page.attach", "page.setTitle"],
    });
});

test("leave out what setters cover", () => {
    // let people set a step's state and title, through a move or an edit of both
    const step = defineObject(
        {
            name: "step",
            plural: "steps",
            title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
            scope: device,
            fields: {
                title: field.string(schema.string()).labeled(t`title`),
                state: field
                    .state({
                        initial: "todo",
                        final: ["done"],
                        transitions: {
                            finish: { from: ["todo"], to: "done", permission: "write" },
                        },
                    })
                    .labeled(t`state`),
            },
            access: { permissions: { write: none() } },
        },
        (method) => ({
            edit: method.update({ fields: ["title", "state"] }),
        }),
    );
    const names = step
        .actions([{ id: "step-1", title: "Plan", state: "todo" }], [], PERSON)
        .map(({ name }) => name);

    // expect only the setters
    expect(names).toEqual(["step.setTitle", "step.setState"]);
});

test("title a transition by the state it enters", () => {
    // title the states of steps, leaving the states of tickets untitled
    const transitions = {
        finish: { from: ["todo"], to: "done", permission: "write" },
        reopen: { from: ["done"], to: "todo", permission: "write" },
    };
    const step = defineObject({
        name: "step",
        plural: "steps",
        title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
        scope: device,
        fields: {
            state: field.state({
                initial: "todo",
                final: ["done"],
                states: {
                    todo: { title: t.context("option")`To do` },
                    done: { title: t.context("option")`Done` },
                },
                transitions,
            }),
        },
        access: { permissions: { write: none() } },
    });
    const ticket = defineObject({
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: device,
        fields: { state: field.state({ initial: "todo", final: ["done"], transitions }) },
        access: { permissions: { write: none() } },
    });

    // title the entered state, or use its stored name, isolated in the sentence
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const titled = [
        step.actionTitle("finish"),
        step.actionTitle("reopen"),
        ticket.actionTitle("finish"),
    ].map((title) => (title === undefined ? undefined : localization.render(title)));
    expect(titled).toEqual([
        "Move to \u2068Done\u2069",
        "Move to \u2068To do\u2069",
        "Move to \u2068done\u2069",
    ]);

    // allow each transition from the states it leaves alone
    const allowed = ["finish", "reopen"].map((name) =>
        ["todo", "done"].map((state) => step.meets(name, { id: "step-1", state }, 0)),
    );
    expect(allowed).toEqual([
        [true, false],
        [false, true],
    ]);

    // read the state each transition moves to by its title, or its stored name
    const moved = [
        step.transition("finish"),
        step.transition("reopen"),
        ticket.transition("finish"),
    ].map((transition) => transition?.to);
    expect(
        moved.map((title) =>
            title === undefined || typeof title === "string" ? title : localization.render(title),
        ),
    ).toEqual(["Done", "To do", "done"]);
});

test("offer preset actions", () => {
    // close teams by a preset, and rename them by one of the fields an edit takes
    const owner = { package: notes };
    const close = defineAction(
        {
            name: "team.close",
            title: t`Close`,
            icon: "circle",
            input: { teams: selected(team) },
            call: ({ teams }) => teams.prepare("edit", { status: "closed" }),
        },
        owner,
    );
    const rename = defineAction(
        {
            name: "team.rename",
            title: t`Rename`,
            icon: "circle",
            input: { teams: selected(team), name: field.string(schema.string()) },
            call: ({ teams, name }) => teams.prepare("edit", { name }),
        },
        owner,
    );
    const names = (declared: readonly Action[]) =>
        team.actions([{ id: "team-1" }], declared, PERSON).map((action) => action.name);

    // expect both beside the setters, which leave the edit nothing to add
    expect([names([close]), names([rename])]).toEqual([
        ["team.close", "team.setName", "team.setStatus"],
        ["team.rename", "team.setName", "team.setStatus"],
    ]);
});

test("tell the calls that write values of their own", () => {
    // close teams by a preset status, and rename them by a name the person gives
    const owner = { package: notes };
    const close = defineAction(
        {
            name: "team.close",
            title: t`Close`,
            icon: "circle",
            input: { teams: selected(team) },
            call: ({ teams }) => teams.prepare("edit", { status: "closed" }),
        },
        owner,
    );
    const setter = team.setter("name");

    expect([close.call?.isPresetting, setter.call?.isPresetting]).toEqual([true, false]);
});

test("refuse invalid inputs", async () => {
    const owner = { package: notes };
    const refused = [
        await refusal(() =>
            defineAction(
                {
                    name: "team.reserved",
                    title: t`Reserved`,
                    icon: "circle",
                    input: { me: field.string(schema.string()) },
                    call: (variables) => team.prepare("create", { name: variables.me }),
                },
                owner,
            ),
        ),
        await refusal(() =>
            defineAction(
                {
                    name: "team.several",
                    title: t`Several`,
                    icon: "circle",
                    input: { teams: selected(team) },
                    call: ({ teams }) => team.prepare("create", { name: teams.name }),
                },
                owner,
            ),
        ),
    ];

    // read a closed team where only open ones apply, on an input that is no target
    const copy = defineAction(
        {
            name: "team.copyOpen",
            title: t`Duplicate`,
            icon: "circle",
            input: { source: current(team, { status: "open" }) },
            call: ({ source }) => team.prepare("create", { name: source.name }),
        },
        owner,
    );
    const source = team.policy.reference("device-1", "team-1");
    const row = { id: "team-1", name: "Atlas", status: "closed" };

    expect([...refused, await refusal(() => invoked(copy, { source }, [row]))]).toEqual([
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "action 'team.reserved' is invalid: its input 'me' has a name calls read for themselves",
        ],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "action 'team.several' is invalid: its input 'teams' takes several objects, but the call acts on others",
        ],
        [
            "PRECONDITION_FAILED",
            "CALL_BLOCKED",
            "cannot call 'team.create': does not apply to team 'team-1'",
        ],
    ]);
});

test("read schema choices", () => {
    // a page's own action over each kind of schema
    const group = defineAction(
        {
            name: "group",
            title: t`Group by…`,
            icon: "circle",
            input: {
                field: schema.enum(["status", "assignee"]),
                limit: schema.number().default(10),
                title: schema.string().exactOptional(),
                isShown: schema.boolean(),
                range: schema.object({ start: schema.number() }),
            },
        },
        { package: notes },
    );

    expect(group.inputs.map(({ name, presence, type }) => [name, presence, type])).toEqual([
        [
            "field",
            "required",
            {
                kind: "choice",
                choices: [{ value: "status" }, { value: "assignee" }],
                machine: undefined,
            },
        ],
        ["limit", "default", { kind: "number" }],
        ["title", "optional", { kind: "text", form: "plain" }],
        ["isShown", "required", { kind: "boolean" }],
        [
            "range",
            "required",
            {
                kind: "json",
                schema: JsonValue.object(toJsonSchema(schema.object({ start: schema.number() }))),
            },
        ],
    ]);
});

test("read declared place keys", async () => {
    // plan the week a calendar shows, named by its space
    const owner = { package: notes };
    const visibleWeek = definePlaceKey(
        {
            name: "visible-week",
            label: t`Week`,
            schema: schema.object({ start: schema.number(), end: schema.number() }),
        },
        owner,
    );
    const plan = defineAction(
        {
            name: "issue.planWeek",
            title: t`Plan this week`,
            icon: "circle",
            input: { week: visibleWeek },
            call: ({ week }) => issue.prepare("create", { title: space, dueAt: week.end }),
        },
        owner,
    );
    const call = present(plan.call, "the action's call");
    const calendar = new Place().with(visibleWeek, () => ({ start: 1, end: 2 }));
    const page = new Place().with(visibleWeek, () => ({ start: 3, end: 4 }));
    const resolved = call.resolve([calendar, page], {});

    expect({
        described: call.describe().inputs,
        resolved,
        calls: await invoked(plan, resolved.values),
        missing: await refusal(() => invoked(plan, {})),
        wrong: await Promise.all(
            [
                { issues: project.policy.reference("device-1", "project-1") },
                { issues: "issue-1" },
            ].map((values) =>
                refusal(() =>
                    ActionCall.of(issue, "edit").calls(
                        { values: { id: values.issues } },
                        { context: PERSON, typeOf, read: async () => [] },
                    ),
                ),
            ),
        ),
    }).toEqual({
        described: [
            {
                name: "week",
                label: t`Week`,
                presence: "required",
                kind: "json",
                schema: JsonValue.object(toJsonSchema(visibleWeek.schema)),
                placeKey: visibleWeek.key,
            },
        ],
        resolved: { values: { week: { start: 1, end: 2 } }, initial: {}, asked: [] },
        calls: [{ scope: undefined, input: { title: "device-1", dueAt: 2 } }],
        missing: [
            "PRECONDITION_FAILED",
            "CALL_BLOCKED",
            "cannot call 'issue.create': input 'week' is missing",
        ],
        // a project, and a bare identifier, where an issue belongs
        wrong: [
            ["BAD_REQUEST", "INPUT_INVALID", "invalid input: id: it takes issue, not project"],
            ["BAD_REQUEST", "INPUT_INVALID", "invalid input: id: it takes issue, not string"],
        ],
    });
});

test("reference created objects once their home answers", () => {
    // leave out a role its home has not answered, in the page and over a channel
    const { call } = role.action("create");
    const created = present(call, "the call of role.create");
    expect(created.created([undefined, null])).toEqual([]);

    // reference an answered one
    const id = Role.VIEWER.id;
    expect(created.created([{ scope: "space-1", id }])).toEqual([role.reference("space-1", id)]);
});

test("take a group's members as who to share with", () => {
    // take a person, and everyone in a group
    const { call } = relationship.action("create");
    const subject = present(call, "the call of relationship.create").inputs.find(
        ({ name }) => name === "subject",
    );
    const group = principal.group.reference("account-1", "group-1");
    const taken = [principal.user.reference(Scope.universe.id, "user-1"), group].flatMap((each) => [
        subject?.accepts({ ...each }),
        subject?.accepts({ ...each, relation: "member" }),
    ]);
    expect(taken).toEqual([true, true, true, true]);

    // refuse anything else
    expect(subject?.accepts("ada@example.test")).toBe(false);
});

test("pick the values a move takes from those its place gives", () => {
    // declare cards with an order, and plain objects without one, each under a parent
    const shape = {
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: device,
        fields: { title: field.string(schema.string()) },
    };
    const nesting = nested({ in: "self", optional: true, add: "write", move: "write" });
    const card = defineObject(
        { name: "card", plural: "cards", ...shape, traits: [orderable(), nesting] },
        () => ({}),
    );
    const plain = defineObject(
        { name: "plain", plural: "plains", ...shape, traits: [nesting] },
        () => ({}),
    );

    // leave out the place where the objects have no order, and a value neither takes
    const given = { parent: null, after: "card-1", color: "red" };
    expect([card, plain].map((type) => present(type.movement(), "the move").pick(given))).toEqual([
        { parent: null, after: "card-1" },
        { parent: null },
    ]);
});

/** Visits with a time or whole days. */
const visit = defineObject(
    {
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: [principal.space],
        fields: {
            when: field
                .variant({
                    timed: {
                        title: t`At a time`,
                        members: { startsAt: field.time(), endsAt: field.time() },
                    },
                    days: {
                        title: t`All day`,
                        members: { startsOn: field.date(), endsOn: field.date() },
                    },
                })
                .labeled(t.context("label")`when`),
            place: field
                .struct({ city: field.string(), floor: field.integer() })
                .labeled(t.context("label")`place`),
            links: field.json(schema.array(schema.string())).labeled(t.context("label")`links`),
            isOpen: field.boolean().labeled(t.context("label")`open`),
        },
        traits: [
            timed({
                in: "when",
                kinds: {
                    timed: { start: "startsAt", end: "endsAt" },
                    days: { start: "startsOn", end: "endsOn" },
                },
            }),
        ],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

test("title structures in words", () => {
    // read the title of each value
    const locale = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });
    const startsAt = Date.UTC(2026, 11, 23, 20, 29);
    const values: readonly (readonly [string, JsonValue])[] = [
        ["when", { kind: "timed", startsAt, endsAt: startsAt + 30 * 60_000 }],
        ["when", { kind: "days", startsOn: "2026-12-23", endsOn: "2026-12-24" }],
        ["when", { kind: "timed" }],
        ["place", { city: "Zurich", floor: 2 }],
        ["links", ["one", "two"]],
        ["isOpen", true],
    ];
    const titles = values.map(([name, value]) => {
        const action = visit.setter(name);
        const input = present(
            action.inputs.find((each) => each.name === name),
            `the input '${name}'`,
        );
        const { title } = action.choice(input, value, locale, { now: 0, timeZone: "UTC" });

        // replace narrow spaces
        return title.replaceAll(/\s/gu, " ");
    });

    expect(titles).toEqual([
        "Wed, Dec 23, 8:29 – 8:59 PM",
        "Wed, Dec 23 – Thu, Dec 24",
        "At a time",
        "City: Zurich, Floor: 2",
        "one, two",
        "yes",
    ]);
});

test("leave a picked object of any type to the person", () => {
    // point a link at whatever the person picks, from an issue's page
    const target = ActionInput.of("target", field.reference());
    const page = Place.current(issue.reference("device-1", "issue-1"));

    expect(target.shown([page])).toBeUndefined();
});

test("take the selected objects of any type", () => {
    // declare an action on whatever the person selected
    const send = defineAction(
        {
            name: "object.send",
            title: t`Send`,
            icon: "circle",
            input: { objects: selectedObjects },
        },
        { package: notes },
    );
    const [input] = send.inputs;
    const shown = (places: readonly Place[]) => present(input, "the input").shown(places);

    // select an issue and a project, on the page of another issue
    const one = issue.reference("device-1", "issue-1");
    const atlas = project.reference("device-1", "project-1");
    const page = Place.current(issue.reference("device-1", "issue-2"));

    // take the selected ones, else the one the person is on
    expect({
        selected: shown([Place.selected([one, atlas]), page]),
        current: shown([page]),
        none: shown([]),
    }).toEqual({
        selected: [one, atlas],
        current: issue.reference("device-1", "issue-2"),
        none: undefined,
    });
});

/** Define a room with two properties and an action. */
function defineRoom(actions?: readonly string[]) {
    // define the type
    const room = defineObject(
        {
            name: "room",
            plural: "rooms",
            icon: "circle",
            title: t`rooms`,
            scope: [principal.space],
            ...(actions === undefined ? {} : { actions }),
            fields: {
                title: field.string(schema.string().max(100)).labeled(t`title`),
                size: field.enum(["small", "large"]).labeled(t`size`),
                floor: field.enum(["low", "high"]).labeled(t`floor`),
                mood: field
                    .enum(["good", "bad"])
                    .personal()
                    .labeled(t`mood`),
            },
            access: {
                permissions: { read: through("scope", "read"), write: through("scope", "write") },
            },
            attachments: [tagging.attach({ by: "write" })],
            traits: [
                presentable({ properties: ["floor", "mood", "size"] }),
                archivable({ by: "write" }),
                trashable({ by: "write" }),
            ],
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );

    // define its own action
    const sweep = defineAction({
        name: "room.sweep",
        title: t`Sweep`,
        icon: "circle",
        input: { rooms: selected(room) },
        call: ({ rooms }) => rooms.prepare("update", { floor: "low" }),
    });

    return { room, sweep };
}

/** List the names of a room's main actions. */
function mainOf(actions?: readonly string[], options?: MainActionsOptions): readonly string[] {
    // list every action from the last to the first
    const { room, sweep } = defineRoom(actions);
    const listed = [
        room.action("delete"),
        room.action("archive"),
        ...room.setters(),
        tagging.action("create", room),
        sweep,
    ];

    return Action.main(listed, options).map(({ name }) => name);
}

test("list the main actions in the order of the type", () => {
    // list the main actions of each room
    expect({
        derived: mainOf(),
        declared: mainOf(["sweep", "tagging.create"]),
        setters: mainOf(["sweep"], { setters: 1 }),
    }).toEqual({
        derived: ["room.tagging.create", "room.archive", "room.delete"],
        declared: ["room.sweep", "room.tagging.create", "room.archive", "room.delete"],
        setters: ["room.sweep", "room.setFloor", "room.archive", "room.delete"],
    });
});

test("refuse a main action the type does not have", async () => {
    // refuse an action the package does not list
    const { room, sweep } = defineRoom(["sweep"]);
    const known = definePackage({ ...testIdentity, objects: [room], actions: [sweep] });

    expect([
        Object.keys(known.actions),
        await refusal(() => definePackage({ ...testIdentity, objects: [room] })),
    ]).toEqual([
        ["room.sweep"],
        [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            "action 'sweep' of object 'room' is invalid: the object has no such action",
        ],
    ]);
});
