import { principal, relation, union } from "@destack/access";
import { Condition } from "@destack/db";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { type JsonObject, present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { Mention } from "../markdown/mention.ts";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { customizable } from "../trait/customizable.ts";
import { Comparison } from "../filter/comparison.ts";
import { mergeable } from "../trait/mergeable.ts";
import { nested } from "../trait/nested.ts";
import { orderable } from "../trait/orderable.ts";
import { presentable } from "../trait/presentable.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { templated } from "../trait/templated.ts";
import { trashable } from "../trait/trashable.ts";
import { space } from "../test/space.ts";
import { tag, tagging } from "../tag/index.ts";
import { RelationGraph } from "../query/query.ts";
import { type FlagContext, FlagSet } from "./flag.ts";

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
    (method) => ({ create: method.create() }),
);

/** An errand, which its writers tag. */
const errand = defineObject(
    {
        name: "errand",
        plural: "errands",
        title: t`${plural(argument("count"), { one: "errand", other: "errands" })}`,
        scope: [principal.space],
        fields: { title: field.string() },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
    },
    (method) => ({ create: method.create() }),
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
        traits: [
            nested({ in: "self", optional: true, add: "write" }),
            presentable({ properties: ["title"] }),
        ],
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

/** A chore with the time it takes, in a room another package keeps. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            estimate: field.duration("millisecond").optional(),
            room: field.string(schema.identifier("room")).optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({ create: method.create() }),
);

/** Tuesday 6 October 2026, 15:00 UTC, when the flags are read. */
const NOW = Date.UTC(2026, 9, 6, 15, 0);

/** Ben, whom `@ben` finds. */
const BEN = principal.user.reference("universe", "user-2");

/** Read a calendar day in UTC as its midnight. */
function day(month: number, date: number): number {
    return Date.UTC(2026, month - 1, date);
}

/** Read flags as user-1 in a time zone, finding Ben, sending a path as its name. */
function contextOf(options: Partial<FlagContext> = {}): FlagContext {
    return {
        names: "value",
        option: ({ name }) => `--${name}`,
        me: "user-1",
        now: NOW,
        timeZone: "UTC",
        find: async () => BEN,
        identify: async (word, identity) => `${identity}-${word}`,
        word: (subject, type) =>
            Subject.same(subject, BEN) ? (type === "mention" ? "ben" : "@ben") : subject.id,
        send: async (path) => ({ name: path }),
        localization: Localization.of(SOURCE_LOCALE, [], {
            timeZone: "UTC",
            bidiIsolation: "none",
        }),
        ...options,
    };
}

/** Read each flag's help line and argument by its name. */
function usages(flags: FlagSet): [string, string, string | undefined][] {
    const { localization } = contextOf();

    return flags.flags.map((flag) => {
        const { description, argument: taken } = flag.usage(localization);

        return [flag.name, description, taken];
    });
}

/** Write an input as flags and read them back. */
async function roundTrip(
    flags: FlagSet,
    input: JsonObject,
    context: FlagContext,
): Promise<JsonObject> {
    // read the written words back as options
    const words = flags.format(input, context);
    const options: Record<string, string | boolean> = {};
    for (let index = 0; index < words.length; index += 1) {
        const word = words[index] ?? "";
        const next = words[index + 1];
        if (next === undefined || next.startsWith("--")) {
            options[word.replace(/^--(no-)?/u, "")] = !word.startsWith("--no-");
        } else {
            options[word.slice(2)] = next;
            index += 1;
        }
    }

    return await flags.parse(options, context);
}

test("describe a choice flag by its titles", async () => {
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
    const flags = FlagSet.method(ticket, "create");
    const context = contextOf();

    expect(usages(flags)).toEqual([
        ["rank", "Rank: 0 (No rank), 1 (Urgent), 2 (2 points), 3 (P3)", "0|1|2|3"],
        ["status", "Status: todo (To do), done", "todo|done"],
    ]);

    // take a choice by its value or its title, case and word separators aside
    expect([
        await flags.parse({ rank: "1" }, context),
        await flags.parse({ rank: "urgent" }, context),
        await flags.parse({ rank: "no-rank" }, context),
        await flags.parse({ status: "To Do" }, context),
        await roundTrip(flags, { rank: 2, status: "done" }, context),
    ]).toEqual([
        { rank: 1 },
        { rank: 1 },
        { rank: 0 },
        { status: "todo" },
        { rank: 2, status: "done" },
    ]);
});

test("take text flags as Markdown", async () => {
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
    const replace = FlagSet.method(journal, "replace");

    expect({
        replace: usages(replace),
        update: FlagSet.method(journal, "update").flags.map(({ name }) => name),
    }).toEqual({
        replace: [
            ["body", "Body: Markdown, mentions as @TASK-1, @handle or an identifier", "markdown"],
            [
                "summary",
                "Summary: Markdown, mentions as @TASK-1, @handle or an identifier",
                "markdown",
            ],
        ],
        update: ["title", "body", "summary"],
    });

    // require one text flag
    const splice = FlagSet.method(journal, "splice");
    expect([
        await refusal(() => replace.require({})),
        replace.require({ body: [] }),
        usages(splice).map(([name, description]) => [name, description?.split(":")[0]]),
        await refusal(() => splice.require({ find: "plan" })),
        splice.require({ field: "summary", replacements: [] }),
        await splice.replacements({ find: ["plan"], summary: ["idea"] }, contextOf()),
        await splice.replacements({ summary: ["idea"] }, contextOf()),
        await refusal(() => splice.replacements({ find: ["plan"], body: ["a", "b"] }, contextOf())),
        await refusal(() => splice.replacements({ summary: ["a"], body: ["b"] }, contextOf())),
        splice.calls("splice", { field: "body", replacements: [] }, () => "run"),
    ]).toEqual([
        ["BAD_REQUEST", "FLAG_REQUIRED", "one of '--body', '--summary' is required"],
        undefined,
        [
            ["find", "Passage to replace"],
            ["body", "Body"],
            ["summary", "Summary"],
        ],
        ["BAD_REQUEST", "FLAG_REQUIRED", "one of '--body', '--summary' is required"],
        undefined,
        {
            field: "summary",
            replacements: [{ find: [{ text: "plan" }], text: [{ text: "idea" }] }],
        },
        { field: "summary", replacements: [{ text: [{ text: "idea" }] }] },
        [
            "BAD_REQUEST",
            "FLAG_INVALID",
            "option '--find' is invalid: must be given once for each '--body'",
        ],
        ["BAD_REQUEST", "FLAG_INVALID", "option '--summary' is invalid: '--body' is given too"],
        [{ method: "splice", input: { field: "body", replacements: [], run: "run" } }],
    ]);
});

test("read the words of a JSON input", async () => {
    // schedule a visit with a value of each kind that takes a word
    const visit = defineObject(
        {
            name: "visit",
            plural: "visits",
            title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
            scope: space,
            fields: {
                title: field.string(),
                rank: field.integer({ 0: { title: t`No rank` }, 1: { title: t`Urgent` } }),
                at: field
                    .time()
                    .optional()
                    .labeled(t.context("label")`arrival`),
                arrival: field.string().optional().hidden(),
                guest: field.reference(principal.user).optional(),
                note: field.text(),
            },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ create: method.create(), update: method.update() }),
    );
    const flags = FlagSet.method(visit, "create");
    const words = {
        title: "@today",
        rank: "Urgent",
        at: "@today",
        guest: "@ben",
        note: "Bring *tea*\n\nand cake",
    };
    const values = {
        title: "@today",
        rank: 1,
        at: day(10, 6),
        guest: BEN,
        note: [{ text: "Bring " }, { text: "tea" }, { text: "\n" }, { text: "and cake" }],
    };

    // read words, and keep exact values and null as given
    expect([
        await flags.read(words, contextOf()),
        await flags.read({ ...values, at: null }, contextOf()),
    ]).toEqual([values, { ...values, at: null }]);

    // read names as people write them, leaving an unknown one, and refuse a field given twice
    expect([
        await flags.read({ Arrival: "@today" }, contextOf()),
        await flags.read({ arrival: "@today" }, contextOf()),
        await flags.read({ Title: "Tea", RANK: "urgent", mood: "calm" }, contextOf()),
        await refusal(() => flags.read({ rank: 1, Rank: 0 }, contextOf())),
    ]).toEqual([
        { at: day(10, 6) },
        { arrival: "@today" },
        { title: "Tea", rank: 1, mood: "calm" },
        ["BAD_REQUEST", "FLAG_INVALID", "'Rank' is invalid: 'rank' is given too"],
    ]);

    // write an update's text by itself, after its other fields
    expect([
        flags.calls("update", { rank: 1, note: values.note }, () => "run-1"),
        flags.calls("update", { note: values.note }, () => "run-1"),
        flags.calls("create", values, () => "run-1"),
    ]).toEqual([
        [
            { method: "update", input: { rank: 1 } },
            { method: "replace", input: { field: "note", text: values.note, run: "run-1" } },
        ],
        [{ method: "replace", input: { field: "note", text: values.note, run: "run-1" } }],
        [{ method: "create", input: values }],
    ]);
});

test("take a cover image from a file beside its focus", async () => {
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
    const flags = FlagSet.method(board, "update");

    // send the image at its place in the cover, beside the focus
    expect({
        names: flags.flags.map(({ name }) => name),
        input: await flags.parse({ "cover-file": "cover.png", "cover-focus": "0.25" }, contextOf()),
    }).toEqual({
        names: ["title", "cover-file", "cover-focus"],
        input: { cover: { file: { name: "cover.png" }, focus: 0.25 } },
    });
});

test("take the fields of a merge by their option names", async () => {
    // present a person whose duplicates merge
    const person = defineObject(
        {
            name: "person",
            plural: "people",
            title: t`${plural(argument("count"), { one: "person", other: "people" })}`,
            scope: space,
            fields: { title: field.string(), jobTitle: field.string() },
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
            traits: [trashable({ within: { days: 30 }, by: "write" }), mergeable({ by: "write" })],
        },
        (method) => ({ create: method.create() }),
    );
    const flags = FlagSet.method(person, "merge");
    const take = present(
        flags.flags.find(({ name }) => name === "take"),
        "the take option",
    );

    // read the names, and write them back
    const input = await flags.parse({ take: "title,job-title" }, contextOf());
    const written = take.format(["title", "jobTitle"], contextOf());
    expect({ names: flags.flags.map(({ name }) => name), input, written }).toEqual({
        names: ["duplicate", "take"],
        input: { take: ["title", "jobTitle"] },
        written: "title,job-title",
    });
});

test("filter lists by flags", async () => {
    const relations = new RelationGraph([task]);
    const flags = FlagSet.filter(task, relations);
    const context = contextOf();

    // offer the fields a person sees, enumerations as choices and people by their handle
    expect(usages(flags)).toEqual([
        ["title", "The title", "string"],
        [
            "assignee",
            "The assignee: a person's @handle or email, or a user or agent identifier",
            "@handle|email|id|null",
        ],
        ["due", "The due: a date such as 2026-10-09, or a day such as @tomorrow", "date|@day|null"],
        [
            "start",
            "The start: a date such as 2026-10-09, or a day such as @tomorrow",
            "date|@day|null",
        ],
        ["priority", "The priority: low, normal, high", "low|normal|high"],
        ["status", "The status: open, done", "open|done"],
    ]);

    // read each flag's values as any of them, the person for @me and local dates for time fields
    expect(
        await flags.condition(
            { status: "open,done", assignee: "@me", due: "2026-10-09", title: "Ship it" },
            context,
        ),
    ).toEqual([
        { title: "Ship it" },
        { assignee: { id: "user-1" } },
        { due: { gte: day(10, 9), lt: day(10, 10) } },
        { status: { in: ["open", "done"] } },
    ]);

    // read a filter's weekdays as the coming ones, today included
    expect(await flags.where("due < @friday OR due = @tuesday OR due > @monday", context)).toEqual([
        {
            OR: [
                { due: { lt: day(10, 9) } },
                { due: { gte: day(10, 6), lt: day(10, 7) } },
                { due: { gte: day(10, 13) } },
            ],
        },
    ]);
});

test("keep @me and named days as variables in a stored condition", async () => {
    // read the same names as flags and in a filter
    const relations = new RelationGraph([task]);
    const flags = FlagSet.filter(task, relations);
    const context = contextOf({ names: "variable" });
    const tomorrow = {
        gte: { placeholder: "now1_86400000_day" },
        lt: { placeholder: "now1_172800000_day" },
    };
    const mine = { assignee: { id: { placeholder: "me.id" } } };

    expect({
        flags: await flags.condition({ assignee: "@me", due: "@tomorrow" }, context),
        filters: await Promise.all(
            ["assignee:@me", "assignee != @me", "due < @today", "due:today,@tomorrow"].map(
                async (filter) => await flags.where(filter, context),
            ),
        ),
    }).toEqual({
        flags: [mine, { due: tomorrow }],
        filters: [
            [mine],
            [{ assignee: { id: { OR: [{ ne: { placeholder: "me.id" } }, { isNull: true }] } } }],
            [{ due: { lt: { placeholder: "now1_0_day" } } }],
            [
                {
                    due: {
                        OR: [{ gte: { placeholder: "now1_0_day" }, lt: tomorrow.gte }, tomorrow],
                    },
                },
            ],
        ],
    });

    // refuse a weekday, which would stay this week's
    expect(await refusal(flags.where("due < @friday", context))).toEqual([
        "BAD_REQUEST",
        "FLAG_INVALID",
        "'due' value '@friday' is invalid: save @today, @tomorrow or a date",
    ]);
});

test("build input from flags", async () => {
    const flags = FlagSet.method(task, "create");
    const context = contextOf();
    const input = {
        title: "Ship it",
        assignee: BEN,
        due: day(10, 7),
        start: "2026-10-08",
        priority: "high",
    };

    // read @me and a named day, and write each value back as the words that read it
    expect({
        names: flags.flags.map(({ name }) => name),
        read: await flags.parse(
            { title: "Ship it", assignee: "@me", due: "@tomorrow", priority: "high" },
            context,
        ),
        words: flags.format(input, context),
        again: await roundTrip(flags, input, context),
    }).toEqual({
        names: ["title", "assignee", "due", "start", "priority", "status"],
        read: {
            title: "Ship it",
            assignee: principal.user.reference("universe", "user-1"),
            due: day(10, 7),
            priority: "high",
        },
        words: [
            "--title",
            "Ship it",
            "--assignee",
            "@ben",
            "--due",
            "2026-10-07",
            "--start",
            "2026-10-08",
            "--priority",
            "high",
        ],
        again: input,
    });

    // refuse a value outside the choices
    expect(await refusal(() => flags.parse({ priority: "urgent" }, context))).toEqual([
        "BAD_REQUEST",
        "CHOICE_INVALID",
        "option '--priority' is invalid: takes 'low', 'normal', 'high'",
    ]);
});

test("read relative days in the person's time zone", async () => {
    // set the clock to 23:30 UTC on 24 October 2026, the 25th in Zurich, whose offset falls from +2 to +1 that night
    const context = contextOf({ now: Date.UTC(2026, 9, 24, 23, 30), timeZone: "Europe/Zurich" });
    const relations = new RelationGraph([task]);
    const flags = FlagSet.method(task, "create");
    const days = await Promise.all(
        ["today", "tomorrow", "sunday"].map((name) =>
            FlagSet.filter(task, relations).where({ due: name }, context),
        ),
    );

    // start each day at Zurich's midnight, and read a day as its local date
    expect({
        days: days.flat(),
        dates: [
            await flags.parse({ start: "@today" }, context),
            await flags.parse({ start: "@tomorrow" }, context),
            await flags.parse({ start: "2026-11-02" }, context),
        ],
        refused: await refusal(() => flags.parse({ start: "2026-13-40" }, context)),
    }).toEqual({
        days: [
            { due: { gte: Date.UTC(2026, 9, 24, 22, 0), lt: Date.UTC(2026, 9, 25, 23, 0) } },
            { due: { gte: Date.UTC(2026, 9, 25, 23, 0), lt: Date.UTC(2026, 9, 26, 23, 0) } },
            { due: { gte: Date.UTC(2026, 9, 24, 22, 0), lt: Date.UTC(2026, 9, 25, 23, 0) } },
        ],
        dates: [{ start: "2026-10-25" }, { start: "2026-10-26" }, { start: "2026-11-02" }],
        refused: [
            "BAD_REQUEST",
            "FLAG_INVALID",
            "'start' is invalid: takes a date, such as 2026-10-09 or @friday",
        ],
    });
});

test("read an identifier by the key of its object", async () => {
    const flags = FlagSet.method(chore, "create");

    // read the key through the context, and write the identifier back as given
    expect({
        usage: usages(flags).find(([name]) => name === "room"),
        input: await flags.parse({ room: "kitchen" }, contextOf()),
        words: flags.format({ room: "room-kitchen" }, contextOf()),
    }).toEqual({
        usage: ["room", "The room", "key|id|null"],
        input: { room: "room-kitchen" },
        words: ["--room", "room-kitchen"],
    });
});

test("filter by the health of the last report", async () => {
    // declare a project whose health its last report gives
    const access = {
        permissions: { read: relation("owner"), write: relation("owner") },
        reserved: ["read", "write"],
    } as const;
    const project = defineObject({
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        fields: {
            title: field.string(),
            health: field
                .rollup("last", "reports", { column: "health", by: "createdAt" })
                .labeled(t.context("label")`health`),
        },
        traits: [presentable({ title: "title", properties: ["health"] })],
        access,
    });
    const report = defineObject({
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: space,
        fields: {
            project: field.reference(project),
            health: field.enum(["onTrack", "offTrack"]),
        },
        access,
    });

    // read the flag and the filter as the report's choices
    const relations = new RelationGraph([project, report]);
    const flags = FlagSet.filter(project, relations);
    expect({
        usage: usages(flags).find(([name]) => name === "health"),
        condition: await flags.condition({ health: "offTrack" }, contextOf()),
        filter: await flags.where("health:off-track", contextOf()),
    }).toEqual({
        usage: ["health", "Health: onTrack, offTrack", "onTrack|offTrack|null"],
        condition: [{ health: "offTrack" }],
        filter: [{ health: "offTrack" }],
    });
});

test("filter by a property's name", async () => {
    // name two properties as people do, one with a space
    const report = defineObject({
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: space,
        fields: { title: field.string() },
        access: { permissions: ["read", "write"] },
        traits: [customizable()],
    });
    const relations = new RelationGraph([report]);
    const properties = {
        "properties.p1": field.number().labeled(t`Cost`),
        "properties.p2": field.string().labeled(t`Review state`),
    };
    const { localization } = contextOf();
    const flags = FlagSet.fields(report, relations).adding(properties, localization);

    expect([
        await flags.where("cost > 10", contextOf()),
        await flags.where("review-state:open", contextOf()),
    ]).toEqual([[{ "properties.p1": { gt: 10 } }], [{ "properties.p2": { ilike: "%open%" } }]]);
});

test("read short and ISO 8601 durations", async () => {
    const relations = new RelationGraph([chore]);
    const flags = FlagSet.method(chore, "create");
    const context = contextOf();

    // read each form as milliseconds, write the short form back, then filter by one
    expect([
        await flags.parse({ estimate: "90m" }, context),
        await flags.parse({ estimate: "1h 30m" }, context),
        await flags.parse({ estimate: "PT45S" }, context),
        flags.format({ estimate: 5_400_000 }, context),
        await roundTrip(flags, { estimate: 172_845_000 }, context),
        await FlagSet.filter(chore, relations).where("estimate > 1h", context),
    ]).toEqual([
        { estimate: 5_400_000 },
        { estimate: 5_400_000 },
        { estimate: 45_000 },
        ["--estimate", "1h 30m"],
        { estimate: 172_845_000 },
        [{ estimate: { gt: 3_600_000 } }],
    ]);

    // refuse text that is no duration
    expect(await refusal(() => flags.parse({ estimate: "soon" }, context))).toEqual([
        "BAD_REQUEST",
        "FLAG_INVALID",
        "'estimate' is invalid: takes a duration, such as 1h 30m or PT1H30M",
    ]);
});

test("refuse a call without its required inputs", async () => {
    const flags = FlagSet.method(card, "create");

    expect([await refusal(() => flags.require({})), flags.require({ title: "Plans" })]).toEqual([
        ["BAD_REQUEST", "FLAG_REQUIRED", "'--title' is required"],
        undefined,
    ]);
});

test("take a person by handle, @me or null", async () => {
    const flags = FlagSet.method(card, "create");
    const context = contextOf();

    // find a handle, read @me as the person, null as none, and write a person back
    expect({
        found: await flags.parse({ title: "Ship", owner: "@ben" }, context),
        me: await flags.parse({ owner: "@me" }, context),
        cleared: await flags.parse({ owner: "null" }, context),
        words: flags.format({ owner: principal.user.reference("universe", "user-1") }, context),
        conditions: await FlagSet.filter(card, new RelationGraph([card])).condition(
            { owner: "@ben,@me,null" },
            context,
        ),
    }).toEqual({
        found: { title: "Ship", owner: BEN },
        me: { owner: principal.user.reference("universe", "user-1") },
        cleared: { owner: null },
        words: ["--owner", "@me"],
        conditions: [
            {
                owner: { id: { OR: [{ in: ["user-2", "user-1"] }, { isNull: true }] } },
            },
        ],
    });
});

test("take the tags of a creation separated by commas", async () => {
    // find each tag by its title, and write each back by its identifier
    const flags = FlagSet.method(errand, "create");
    const home = tag.reference("space-1", "tag-home");
    const urgent = tag.reference("space-1", "tag-urgent");
    const context = contextOf({ find: async (word) => (word === "home" ? home : urgent) });

    expect({
        usage: usages(flags).find(([name]) => name === "tag"),
        input: await flags.parse({ title: "Shop", tag: "home, urgent" }, context),
        words: flags.format({ taggings: [home, urgent] }, context),
    }).toEqual({
        usage: ["tag", "Tags, separated by commas", "title|id,title|id"],
        input: { title: "Shop", taggings: [home, urgent] },
        words: ["--tag", "tag-home,tag-urgent"],
    });
});

test("read a JSON filter with the words objects read in", async () => {
    const home = tag.reference("space-1", "tag-home");
    const context = contextOf({ find: async (word) => (word === "home" ? home : BEN) });
    const tasks = FlagSet.filter(task, new RelationGraph([task]));
    const errands = FlagSet.filter(errand, new RelationGraph([errand, tag, tagging]));
    const tagged = { taggings: { tag: { id: "tag-home" } } };

    // match values, lists and none, compare by operators, and keep a stored condition
    expect({
        value: await tasks.where({ status: "done", assignee: "@ben" }, context),
        list: await tasks.where({ priority: ["low", "high"] }, context),
        none: await tasks.where({ assignee: null }, context),
        day: await tasks.where({ due: { gte: "@today", lt: "@friday" } }, context),
        other: await tasks.where({ priority: { ne: "low" } }, context),
        stored: await tasks.where({ assignee: { id: "user-9" }, OR: [{ title: "Ship" }] }, context),
        tagged: await errands.where({ tags: "home" }, context),
        untagged: await errands.where({ tags: null }, context),
        otherwise: await errands.where({ tags: { ne: "home" } }, context),
    }).toEqual({
        value: [{ assignee: { id: "user-2" } }, { status: "done" }],
        list: [{ priority: { in: ["low", "high"] } }],
        none: [{ assignee: { id: { isNull: true } } }],
        day: [{ due: { gte: Date.UTC(2026, 9, 6) } }, { due: { lt: Date.UTC(2026, 9, 9) } }],
        other: [{ priority: { OR: [{ ne: "low" }, { isNull: true }] } }],
        stored: [{ assignee: { id: "user-9" } }, { OR: [{ title: "Ship" }] }],
        tagged: [tagged],
        untagged: [{ NOT: { taggings: true } }],
        otherwise: [{ NOT: tagged }],
    });
});

test("read a written filter as its JSON form", async () => {
    // write each filter as people type it, beside its JSON
    const context = contextOf({ option: ({ key }) => key.join(".") });
    const flags = FlagSet.fields(task, new RelationGraph([task]));
    const both: [string, JsonObject][] = [
        ["Status:Done", { status: "done" }],
        ["priority:low,HIGH", { priority: ["low", "high"] }],
        ["due < friday", { due: { lt: "@friday" } }],
        ["due:null", { due: null }],
        ["assignee:@ben", { assignee: "@ben" }],
        ["assignee != @ben", { assignee: { ne: "@ben" } }],
        ["not assignee:@ben", { NOT: { assignee: "@ben" } }],
        ["status:done or no:due", { OR: [{ status: "done" }, { due: null }] }],
        ["-(status:done or no:due)", { NOT: { OR: [{ status: "done" }, { due: null }] } }],
        ["createdAt > @today", { createdAt: { gt: "@today" } }],
    ];
    const read = await Promise.all(both.map(([written]) => flags.where(written, context)));
    expect(read).toEqual(await Promise.all(both.map(([, json]) => flags.where(json, context))));

    // include an object without the value in each negation
    const other = { assignee: { id: { OR: [{ ne: "user-2" }, { isNull: true }] } } };
    expect([read[5], read[6], read[9]]).toEqual([
        [other],
        [other],
        [{ createdAt: { gte: Date.UTC(2026, 9, 7) } }],
    ]);
    expect(await flags.where("-no:assignee", context)).toEqual([
        { assignee: { id: { isNotNull: true } } },
    ]);

    // read an empty filter as none
    expect(await flags.where(" ", context)).toEqual([]);

    // write "is not" as the filters people edit read it
    const isNot = Comparison.of(task.fields.priority.valueType).find(
        ({ name }) => name === "is-not",
    );
    const [low] = await flags.where("priority != low", context);
    const comparison = low?.["priority"];
    expect(Condition.is(comparison) && isNot?.read(comparison)).toEqual(["low"]);

    // refuse a choice the field does not have
    expect(await refusal(flags.where("priority:hihg", context))).toEqual([
        "BAD_REQUEST",
        "CHOICE_INVALID",
        "option 'priority' is invalid: takes 'low', 'normal', 'high'",
    ]);
});

test("filter by no value", async () => {
    // rank a visit by numbers where 0 stands for none, beside a guest it may lack
    const visit = defineObject({
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            title: field.string(),
            rank: field.integer({
                0: { title: t`No rank` },
                1: { title: t`Urgent` },
                2: { title: t`Low` },
            }),
            guest: field.reference(principal.user).optional(),
        },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    });
    const flags = FlagSet.fields(visit, new RelationGraph([visit]));
    const context = contextOf({ option: ({ key }) => key.join(".") });
    const read = async (filter: string) => await flags.where(filter, context);

    // read each way people write none, in a list and negated, and as text in a title
    expect({
        none: await Promise.all(["rank:none", "rank:null", "no:rank", 'rank:"No rank"'].map(read)),
        some: await Promise.all(["rank != none", "has:rank"].map(read)),
        list: await read("rank:none,urgent"),
        guest: await read("guest:None"),
        others: await read("guest:none,@ben"),
        title: await read("title:none"),
    }).toEqual({
        none: [[{ rank: 0 }], [{ rank: 0 }], [{ rank: 0 }], [{ rank: 0 }]],
        some: [
            [{ rank: { OR: [{ ne: 0 }, { isNull: true }] } }],
            [{ rank: { OR: [{ ne: 0 }, { isNull: true }] } }],
        ],
        list: [{ rank: { in: [0, 1] } }],
        guest: [{ guest: { id: { isNull: true } } }],
        others: [{ guest: { id: { OR: [{ eq: "user-2" }, { isNull: true }] } } }],
        title: [{ title: { ilike: "%none%" } }],
    });
});

test("compare a time with a whole day", async () => {
    const context = contextOf();
    const flags = FlagSet.fields(task, new RelationGraph([task]));
    const read = async (filter: string) => await flags.where(filter, context);

    // take every time of the day, and keep an exact time as it is
    expect({
        on: await read("createdAt:today"),
        by: await read("createdAt <= friday"),
        after: await read("createdAt > 2026-10-09"),
        between: await read("createdAt:2026-10-01..2026-10-09"),
        other: await read("due != 2026-10-09"),
        exact: await read("createdAt > 2026-10-09T12:00:00Z"),
    }).toEqual({
        on: [{ createdAt: { gte: day(10, 6), lt: day(10, 7) } }],
        by: [{ createdAt: { lt: day(10, 10) } }],
        after: [{ createdAt: { gte: day(10, 10) } }],
        between: [{ createdAt: { gte: day(10, 1) } }, { createdAt: { lt: day(10, 10) } }],
        other: [
            {
                due: {
                    OR: [{ OR: [{ lt: day(10, 9) }, { gte: day(10, 10) }] }, { isNull: true }],
                },
            },
        ],
        exact: [{ createdAt: { gt: day(10, 9) + 43_200_000 } }],
    });
});

test("take text as Markdown with linked and typed mentions", async () => {
    const flags = FlagSet.method(note, "create");

    // read a linked mention, a typed key in bold, and typed words in code, a link and an address
    const mentioned = Subject.parse({ ...BEN, type: "task", scope: "space-1", id: "task-1" });
    const body = `Ask ${Mention.markdown(BEN, "Ben")} about **@TASK-1, soon**; not \`@TASK-2\`, [ping @TASK-3](https://destack.app) or a@b.c`;
    const asked: string[] = [];
    const context = contextOf({
        find: async (word) => {
            asked.push(word);

            return mentioned;
        },
    });

    // keep the bold around the found mention, code and links as text, and an email as its link
    expect({ input: await flags.parse({ title: "Seeds", body }, context), asked }).toEqual({
        input: {
            title: "Seeds",
            body: [
                { node: { type: "paragraph", value: null, depth: 0 } },
                { text: "Ask " },
                { node: { type: "mention", value: BEN } },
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

test("write a mention and an embed as Markdown that reads back", async () => {
    // embed an object, which no typed word can, beside text that looks like a mention
    const flags = FlagSet.method(note, "create");
    const body = [
        { node: { type: "paragraph", value: null, depth: 0 } },
        { text: "Ask " },
        { node: { type: "mention", value: BEN } },
        { text: ", not @nobody" },
        {
            node: {
                type: "embed",
                value: {
                    object: task.reference("space-1", "task-1"),
                    layout: null,
                    width: null,
                    align: "start",
                },
                depth: 0,
            },
        },
    ];
    const context = contextOf({ find: async () => BEN });

    expect(await roundTrip(flags, { title: "Seeds", body }, context)).toEqual({
        title: "Seeds",
        body,
    });
});

test("take the key of a type", () => {
    // key a team by a field its properties leave out
    const team = defineObject(
        {
            name: "team",
            plural: "teams",
            title: t`${plural(argument("count"), { one: "team", other: "teams" })}`,
            scope: space,
            fields: { title: field.string(), key: field.string().labeled(t`Key`) },
            key: { on: "key" },
            traits: [presentable({ title: "title", properties: ["title"] })],
            access: {
                permissions: { read: relation("owner"), write: relation("owner") },
                reserved: ["read", "write"],
            },
        },
        (method) => ({ create: method.create() }),
    );

    expect({
        create: FlagSet.method(team, "create").flags.map(({ name }) => name),
        filter: FlagSet.filter(team, new RelationGraph([team])).flags.map(({ name }) => name),
    }).toEqual({ create: ["title", "key"], filter: ["title", "key"] });
});

test("take a parent and nested values by their labels", async () => {
    const context = contextOf();

    // describe a parent and a labeled field, and build a struct and a variant from member flags
    expect({
        step: usages(FlagSet.method(step, "create")),
        shape: FlagSet.method(shape, "create").flags.map(({ name }) => name),
        input: await FlagSet.method(shape, "create").parse(
            { "position-x": "1", "position-y": "2.5", "form-kind": "box", "form-geo": "ellipse" },
            context,
        ),
    }).toEqual({
        step: [
            ["parent", "Parent", "key|id|null"],
            ["title", "Name", "string"],
        ],
        shape: ["position-x", "position-y", "form-kind", "form-geo"],
        input: { position: { x: 1, y: 2.5 }, form: { kind: "box", geo: "ellipse" } },
    });
});

test("offer flags of the fields a person sets, by their labels", () => {
    // declare an ordered, templated item with a JSON field and a color
    const item = defineObject(
        {
            name: "item",
            plural: "items",
            title: t`${plural(argument("count"), { one: "item", other: "items" })}`,
            scope: space,
            fields: { title: field.string(), extra: field.json(schema.jsonObject()) },
            traits: [
                orderable(),
                templated({ by: "write" }),
                presentable({ title: "title", color: true }),
            ],
        },
        (method) => ({ create: method.create() }),
    );

    // offer the template, place, title and color, leaving the JSON to --input
    expect(usages(FlagSet.method(item, "create"))).toEqual([
        ["template", "Template", "key|id"],
        ["after", "After", "key|id|null"],
        ["title", "The title", "string"],
        [
            "color",
            "Color: gray, brown, red, orange, yellow, green, cyan, blue, purple, pink",
            "gray|brown|red|orange|yellow|green|cyan|blue|purple|pink|null",
        ],
    ]);
});
