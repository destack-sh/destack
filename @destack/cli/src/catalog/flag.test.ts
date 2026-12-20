import { space } from "@destack/account/object";
import { expect, test, refusal } from "@destack/test";
import { principal, relation, union } from "@destack/access";
import { Filter } from "@destack/db";
import {
    defineObject,
    field,
    nested,
    orderable,
    presentable,
    RICH_TEXT,
    template,
    templated,
} from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { Subject } from "@destack/sync";
import { schema } from "@destack/schema";
import { FlagSet } from "./flag.ts";
import { argument, plural, t } from "@destack/locale";

/** A task with a person assigned, a due time, a start date, a priority and a state. */
const task = defineObject(
    {
        name: "task",
        plural: "tasks",
        title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
        scope: space,
        fields: {
            title: field.string(schema.string().min(1)),
            assignee: field.reference(principal.user).optional(),
            due: field.time().optional(),
            start: field.date().optional(),
            priority: field.enum(["low", "normal", "high"]).default("normal"),
            status: field.state({
                initial: "open",
                final: ["done"],
                transitions: { complete: { from: ["open"], to: "done", permission: "write" } },
            }),
        },
        access: {
            permissions: { read: union(relation("assignee")), write: relation("assignee") },
        },
    },
    (method) => ({
        create: method.create(),
    }),
);

/** A card with an owner, any principal, which a flag takes as a person. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: { title: field.string(), owner: field.subject().optional() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** A note with rich text, which a flag takes as Markdown. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string(), body: field.text(RICH_TEXT) },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** A labeled step under a parent step. */
const step = defineObject(
    {
        name: "step",
        plural: "steps",
        title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`name`) },
        traits: [nested({ in: "self", optional: true, add: "write" })],
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** A remark attached to an object of any type. */
const remark = defineObject(
    {
        name: "remark",
        plural: "remarks",
        title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
        scope: space,
        fields: { text: field.string() },
        traits: [nested({ in: "any", add: "write" })],
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** A shape at a point, as a box of a geometry or a group. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: space,
        fields: {
            position: field.struct({ x: field.number(), y: field.number() }),
            form: field.variant({
                box: { title: t`Box`, members: { geo: field.enum(["rectangle", "ellipse"]) } },
                group: { title: t`Group`, members: {} },
            }),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** A chore with the time it takes. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: { estimate: field.duration("millisecond").optional() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** Tuesday 6 October 2026, 15:00 local time, when the flags are read. */
const NOW = Date.UTC(2026, 9, 6, 15, 0);

/** Read a local calendar day as its midnight. */
function day(month: number, date: number): number {
    return Date.UTC(2026, month - 1, date);
}

test("describe a choice flag by its titles", () => {
    // rank tickets by number and move them through titled states
    const ticket = defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
            scope: space,
            fields: {
                rank: field
                    .integer({
                        0: { title: t`No rank` },
                        1: { title: t`Urgent` },
                        2: { title: t`2 points` },
                        3: { title: t`P3` },
                    })
                    .labeled(t`Rank`),
                status: field
                    .state({
                        initial: "todo",
                        final: ["done"],
                        states: { todo: { title: t`To do` }, done: { title: t`Done` } },
                        transitions: {
                            finish: { from: ["todo"], to: "done", permission: "write" },
                        },
                    })
                    .labeled(t`Status`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ create: method.create() }),
    );
    const flags = FlagSet.input(ticket, "create");
    const { rank, status } = flags.options();
    const filter = flags.filter("user-1", NOW, "UTC");

    expect([rank?.description, status?.description]).toEqual([
        "Rank: 0 (No rank), 1 (Urgent), 2 (2 points), 3 (P3)",
        "Status: todo (To do), done",
    ]);

    // take a choice by its value or its title, case and word separators aside
    expect([
        flags.input({ rank: "1" }, {}, filter),
        flags.input({ rank: "urgent" }, {}, filter),
        flags.input({ rank: "no-rank" }, {}, filter),
        flags.input({ status: "To Do" }, {}, filter),
    ]).toEqual([{ rank: 1 }, { rank: 1 }, { rank: 0 }, { status: "todo" }]);
});

test("take a replacement's texts as Markdown flags", async () => {
    // write a journal's body and summary whole, one call each
    const journal = defineObject(
        {
            name: "journal",
            plural: "journals",
            title: t`${plural(argument("count"), { one: "journal", other: "journals" })}`,
            scope: space,
            fields: {
                title: field.string(),
                body: field.text(RICH_TEXT).labeled(t`Body`),
                summary: field.text().labeled(t`Summary`),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const replace = FlagSet.input(journal, "replace");
    const options = replace.options();
    const updates = Object.keys(FlagSet.input(journal, "update").options());

    expect(Object.entries(options).map(([name, option]) => [name, option.description])).toEqual([
        ["body", "Body: Markdown, mentions as @TASK-1, @handle or an identifier"],
        ["summary", "Summary: Markdown, mentions as @TASK-1, @handle or an identifier"],
    ]);

    // offer an update the texts its replace writes
    expect(updates).toEqual(["revision", "title", "body", "summary"]);

    // require one flag for a replacement
    expect([
        await refusal(() => replace.require("replace", {})),
        replace.require("replace", { body: "Plans" }),
    ]).toEqual([
        ["BAD_REQUEST", "USAGE_INVALID", "usage is invalid: missing one of '--body', '--summary'"],
        undefined,
    ]);
});

test("take a cover image from a file beside its focus", () => {
    // present a board with a cover, an image within limits
    const board = defineObject(
        {
            name: "board",
            plural: "boards",
            title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
            scope: space,
            fields: { title: field.string() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
            traits: [presentable({ cover: { limits: { accept: ["image/*"], size: 2048 } } })],
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const flags = FlagSet.input(board, "update");
    const sent = new Map(
        flags.files({ "cover-file": "cover.png" }).map(({ flag, path }) => [flag, { name: path }]),
    );

    // read the image at its place in the cover, beside the focus
    expect([
        Object.keys(flags.options()),
        flags.write(flags.input({ "cover-focus": "0.25" }, {}, {}), sent),
    ]).toEqual([
        ["revision", "title", "cover-file", "cover-focus"],
        { cover: { file: { name: "cover.png" }, focus: 0.25 } },
    ]);
});

test("filter lists by flags", () => {
    const flags = FlagSet.rows(task);
    const filter = flags.filter("user-1", NOW, "UTC");

    // offer the fields a person sees, enumerations as choices and references by their relation
    const options = flags.options();
    expect([Object.keys(options), options["priority"], options["assignee"]]).toEqual([
        ["title", "due", "start", "priority", "status", "assignee"],
        {
            type: "string",
            description: "The priority: low, normal, high",
            argument: "low|normal|high",
        },
        { type: "string", description: "The assignee", argument: "id|null" },
    ]);

    // read each flag's values as any of them, the person for @me and local dates for time fields
    expect(
        flags.condition(
            { status: "open,done", assignee: "@me", due: "2026-10-09", title: "Ship it" },
            filter,
        ),
    ).toEqual({
        AND: [
            { title: "Ship it" },
            { due: day(10, 9) },
            { OR: [{ status: "open" }, { status: "done" }] },
            { assignee: { id: "user-1" } },
        ],
    });

    // read a search beside the flags
    expect(flags.condition({ search: "ship it", priority: "high" }, filter)).toEqual({
        AND: [{ SEARCH: "ship it" }, { priority: "high" }],
    });

    // read a filter's weekdays as the coming ones, today included
    expect(Filter.parse("due < @friday OR due = @tuesday OR due > @monday", filter)).toEqual({
        OR: [{ due: { lt: day(10, 9) } }, { due: day(10, 6) }, { due: { gt: day(10, 12) } }],
    });
});

test("build input from flags", async () => {
    const flags = FlagSet.input(task, "create");
    const filter = flags.filter("user-1", NOW, "UTC");

    // write the flags over the JSON input, leaving the scope and request to the call
    expect(Object.keys(flags.options())).toEqual([
        "title",
        "assignee",
        "due",
        "start",
        "priority",
        "status",
    ]);
    expect(flags.options()["due"]?.argument).toEqual("date|@day");
    expect(
        flags.input(
            { title: "Ship it", assignee: "@me", due: "@tomorrow", priority: "high" },
            { title: "Draft", status: "open" },
            filter,
        ),
    ).toEqual({
        title: "Ship it",
        status: "open",
        assignee: { id: "user-1" },
        due: day(10, 7),
        priority: "high",
    });
    expect(await refusal(() => flags.input({ priority: "urgent" }, {}, filter))).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "option '--priority' is invalid: takes 'low', 'normal', 'high'",
    ]);
});

test("read relative days", () => {
    // set the clock to 23:30 UTC on 24 October 2026, the 25th in Zurich, whose offset falls from +2 to +1 that night
    const filter = FlagSet.rows(task).filter(
        undefined,
        Date.UTC(2026, 9, 24, 23, 30),
        "Europe/Zurich",
    );

    // start each day at Zurich's midnight: +2 before the change, +1 after it
    expect([
        filter.values?.["today"],
        filter.values?.["tomorrow"],
        filter.values?.["sunday"],
    ]).toEqual([
        Date.UTC(2026, 9, 24, 22, 0),
        Date.UTC(2026, 9, 25, 23, 0),
        Date.UTC(2026, 9, 24, 22, 0),
    ]);
});

test("read days as dates", async () => {
    // set the clock to 23:30 UTC on 24 October 2026, the 25th in Zurich
    const flags = FlagSet.input(task, "create");
    const filter = flags.filter(undefined, Date.UTC(2026, 9, 24, 23, 30), "Europe/Zurich");

    // read a day as its local date, and a date as itself
    expect([
        flags.options()["start"]?.argument,
        flags.input({ start: "@today" }, {}, filter),
        flags.input({ start: "@tomorrow" }, {}, filter),
        flags.input({ start: "2026-11-02" }, {}, filter),
    ]).toEqual([
        "date|@day",
        { start: "2026-10-25" },
        { start: "2026-10-26" },
        { start: "2026-11-02" },
    ]);

    // refuse a day the calendar lacks
    expect(await refusal(() => flags.input({ start: "2026-13-40" }, {}, filter))).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "'start' is invalid: takes a date, such as 2026-10-09 or @friday",
    ]);
});

test("read durations in their short shape and in ISO 8601", async () => {
    const flags = FlagSet.input(chore, "create");
    const filter = flags.filter(undefined, NOW, "UTC");

    // read each shape as milliseconds, and filter by a duration
    expect([
        flags.options()["estimate"]?.argument,
        flags.input({ estimate: "90m" }, {}, filter),
        flags.input({ estimate: "1h 30m" }, {}, filter),
        flags.input({ estimate: "2d" }, {}, filter),
        flags.input({ estimate: "PT45S" }, {}, filter),
        Filter.parse("estimate > 1h", filter),
    ]).toEqual([
        "duration",
        { estimate: 5_400_000 },
        { estimate: 5_400_000 },
        { estimate: 172_800_000 },
        { estimate: 45_000 },
        { estimate: { gt: 3_600_000 } },
    ]);

    // refuse text that is no duration
    expect(await refusal(() => flags.input({ estimate: "soon" }, {}, filter))).toEqual([
        "BAD_REQUEST",
        "USAGE_INVALID",
        "'estimate' is invalid: takes a duration, such as 1h 30m or PT1H30M",
    ]);
});

test("refuse a call without its required inputs", async () => {
    const flags = FlagSet.input(card, "create");

    expect([
        await refusal(() => flags.require("create", {})),
        flags.require("create", { title: "Plans" }),
    ]).toEqual([
        ["BAD_REQUEST", "USAGE_INVALID", "usage is invalid: missing '--title'"],
        undefined,
    ]);
});

test("filter rows by people named by handle or email", async () => {
    const flags = FlagSet.rows(card);
    const filter = flags.filter("user-1", NOW, "UTC");

    // find the people, passing @me, identifiers and null through
    const ben = principal.user.reference("universe", "user-2");
    const options = await flags.addressFilter(
        { owner: "@ben,@me,user-3,null", title: "Ship" },
        filter,
        async () => ben,
    );
    expect({ options, where: flags.condition(options, filter) }).toEqual({
        options: { owner: "user-2,@me,user-3,null", title: "Ship" },
        where: {
            AND: [
                { title: "Ship" },
                {
                    OR: [
                        { owner: { id: "user-2" } },
                        { owner: { id: "user-1" } },
                        { owner: { id: "user-3" } },
                        { owner: { id: { isNull: true } } },
                    ],
                },
            ],
        },
    });
});

test("type an attachment's parent by its identifier", () => {
    const flags = FlagSet.input(remark, "create");
    const typed = flags.refer({ parent: "card-1" }, "space-1", () => card.typeReference);

    expect({ options: Object.keys(flags.options()), typed }).toEqual({
        options: ["text", "parent"],
        typed: { parent: { ...card.typeReference, scope: "space-1", id: "card-1" } },
    });
});

test("take a subject flag", async () => {
    const flags = FlagSet.input(card, "create");
    const filter = flags.filter("user-1", NOW, "UTC");

    // address the person of a handle, as the command line resolves it, apart from the other flags
    const ben = principal.user.reference("universe", "user-2");
    const given = { title: "Ship", owner: "@ben" };
    expect({
        options: Object.keys(flags.options()),
        argument: flags.options()["owner"]?.argument,
        input: flags.input(given, {}, filter),
        addressed: await flags.address(given, async () => ben),
        cleared: await flags.address({ owner: "null" }, async () => ben),
    }).toEqual({
        options: ["title", "owner"],
        argument: "@handle|email|id",
        input: { title: "Ship" },
        addressed: { owner: ben },
        cleared: { owner: null },
    });
});

test("take a text flag as Markdown with linked and typed mentions", async () => {
    const flags = FlagSet.input(note, "create");
    const filter = flags.filter("user-1", NOW, "UTC");

    // read a linked mention, a typed key in bold, and typed words in code, a link and an address
    const ben = principal.user.reference("universe", "user-2");
    const mentioned = Subject.parse({ ...ben, type: "task", scope: "space-1", id: "task-1" });
    const body = `Ask ${Mention.markdown(ben, "Ben")} about **@TASK-1, soon**; not \`@TASK-2\`, [ping @TASK-3](https://destack.app) or a@b.c`;
    const asked: string[] = [];
    const find = async (word: string) => {
        asked.push(word);

        return mentioned;
    };

    // keep the bold around the found mention, code and links as text, and an email as its link
    expect({
        argument: flags.options()["body"]?.argument,
        input: flags.input({ title: "Seeds", body }, {}, filter),
        mentioned: await flags.mention({ title: "Seeds", body }, find),
        asked,
    }).toEqual({
        argument: "markdown",
        input: { title: "Seeds" },
        mentioned: {
            body: [
                { node: { type: "paragraph", value: null, depth: 0 } },
                { text: "Ask " },
                { node: { type: "mention", value: ben } },
                { text: " about " },
                { node: { type: "mention", value: mentioned } },
                { text: ", soon", marks: { bold: true } },
                { text: "; not " },
                { text: "@TASK-2", marks: { code: true } },
                { text: ", " },
                { text: "ping @TASK-3", marks: { link: { href: "https://destack.app" } } },
                { text: " or " },
                { text: "a@b.c", marks: { link: { href: "mailto:a@b.c" } } },
            ],
        },
        asked: ["TASK-1"],
    });
});

test("take a parent flag by its identifier", () => {
    // offer one flag of the parent's identifier
    const flags = FlagSet.input(step, "create");
    const filter = flags.filter("user-1", NOW, "UTC");
    const options = Object.entries(flags.options()).map(([name, option]) => [
        name,
        option.description,
    ]);

    // describe fields by their labels
    expect([options, flags.input({ title: "Draft", parent: "step-1" }, {}, filter)]).toEqual([
        [
            ["parent", "Parent"],
            ["title", "Name"],
        ],
        { title: "Draft", parent: { id: "step-1" } },
    ]);
});

test("build structs and variants from nested flags", () => {
    // give each member its own flag, and a variant's kind as one of its kinds
    const flags = FlagSet.input(shape, "create");
    const filter = flags.filter("user-1", NOW, "UTC");

    expect({
        options: Object.keys(flags.options()),
        input: flags.input(
            { "position-x": "1", "position-y": "2.5", "form-kind": "box", "form-geo": "ellipse" },
            {},
            filter,
        ),
    }).toEqual({
        options: ["position-x", "position-y", "form-kind", "form-geo"],
        input: { position: { x: 1, y: 2.5 }, form: { kind: "box", geo: "ellipse" } },
    });
});

test("offer flags of the fields a person sets", () => {
    // declare an item ordered by a fractional index, with a JSON field and a color
    const ordered = defineObject(
        {
            name: "item",
            plural: "items",
            title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
            scope: space,
            fields: {
                title: field.string(),
                position: field.fractionalIndex(),
                extra: field.json(schema.jsonObject()),
            },
            traits: [presentable({ title: "title", color: true })],
        },
        (method) => ({ create: method.create() }),
    );

    // offer the title and the color, leaving the order and the JSON to --input
    expect(Object.keys(FlagSet.input(ordered, "create").options())).toEqual([
        "title",
        "position",
        "color",
    ]);
});

test("offer a creation's place and template by their labels", () => {
    // declare an ordered, templated item
    const item = defineObject(
        {
            name: "item",
            plural: "items",
            title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
            scope: space,
            fields: { title: field.string() },
            traits: [orderable(), templated({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const flags = FlagSet.input(item, "create");

    // label each flag, and write the template given by identifier as its reference in the scope
    expect({
        options: Object.entries(flags.options()).map(([name, option]) => [
            name,
            option.description,
        ]),
        template: flags.refer({ template: "template-1" }, "space-1", () => {
            throw new Error("only an attachment's parent is typed by its identifier");
        }),
    }).toEqual({
        options: [
            ["after", "After"],
            ["title", "The title"],
            ["template", "Template"],
        ],
        template: { template: { ...template.typeReference, scope: "space-1", id: "template-1" } },
    });
});
