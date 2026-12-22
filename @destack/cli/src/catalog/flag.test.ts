import { join } from "node:path";
import { space } from "@destack/account/object";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { testHost } from "@destack/test/host";
import { principal, relation, union } from "@destack/access";
import {
    defineObject,
    field,
    type FlagContext,
    FlagSet,
    presentable,
    RelationGraph,
    RICH_TEXT,
} from "@destack/object";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { CommandFlagSet, ListOptions } from "./flag.ts";
import type { CommandCall } from "../command/command.ts";
import { TestCli } from "../test/cli.ts";
import { TERMINAL_SOURCE } from "../terminal/terminal.ts";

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

/** The relations of a task. */
const RELATIONS = new RelationGraph([task]);

/** Tuesday 6 October 2026, 15:00 UTC, when the flags are read. */
const NOW = Date.UTC(2026, 9, 6, 15, 0);

/** Read a task's list options and filter words as user-1. */
function listOptions(options: CommandCall["options"], rest: readonly string[] = []): ListOptions {
    return new ListOptions(task, RELATIONS, { options, rest }, listFlags());
}

/** The properties people added to tasks: a number, and a select stored by its options' keys. */
const PROPERTIES = {
    "properties.pCost": field.number().labeled(t`Cost`),
    "properties.pStage": field
        .enum({ oFirst: { title: t`Draft` }, oSecond: { title: t`In review` } })
        .labeled(t`Stage`),
};

/** Read a task's list flags as user-1, finding no one. */
function listFlags(): CommandFlagSet {
    return flagsOf(FlagSet.filter(task, RELATIONS));
}

/** Read a set's flags as user-1 beside the properties, finding no one. */
function flagsOf(set: FlagSet): CommandFlagSet {
    const context: FlagContext = {
        names: "value",
        option: ({ name }) => `--${name}`,
        me: "user-1",
        now: NOW,
        timeZone: "UTC",
        find: async (word) => {
            throw new Error(`'${word}' is unknown`);
        },
        identify: async (word) => {
            throw new Error(`'${word}' is unknown`);
        },
        word: (subject) => subject.id,
        send: async (path) => ({ name: path }),
        localization: TERMINAL_SOURCE,
    };

    return new CommandFlagSet(set, context, async () => PROPERTIES);
}

test("describe flags as a command's options", () => {
    const options = CommandFlagSet.options(FlagSet.method(task, "create"));

    expect([options["priority"], options["due"]]).toEqual([
        {
            type: "string",
            description: "The priority: low, normal, high",
            argument: "low|normal|high",
        },
        {
            type: "string",
            description: "The due: a date such as 2026-10-09, or a day such as @tomorrow",
            argument: "date|@day|null",
        },
    ]);
});

test("build a list's query from flags, --where, --search, --sort and --fields", async () => {
    // join the flags with the filter and the search, and read the order and the columns
    expect({
        where: await listOptions({
            status: "open,done",
            where: "due < @friday",
            search: "ship",
        }).condition(),
        order: await listOptions({ sort: "-due,title" }).order(),
        columns: await listOptions({ fields: "title,status" }).columns(),
        refused: await refusal(() => listOptions({ fields: "title,mood" }).columns()),
    }).toEqual({
        where: {
            AND: [
                { due: { lt: Date.UTC(2026, 9, 9) } },
                { SEARCH: "ship" },
                { status: { in: ["open", "done"] } },
            ],
        },
        order: { due: "desc", title: "asc" },
        columns: ["title", "status"],
        refused: ["BAD_REQUEST", "USAGE_INVALID", "field 'mood' is invalid: unknown to 'tasks'"],
    });
});

test("name fields as people read them in --fields, --sort and --group", async () => {
    // name a field in any case, and a property by the name people gave it
    expect({
        columns: await listOptions({ fields: "Title,cost" }).columns(),
        order: await listOptions({ sort: "-Cost,Due" }).order(),
        groups: await listOptions({ group: "stage,priority" }).groups(),
        refused: await refusal(() => listOptions({ sort: "mood" }).order()),
    }).toEqual({
        columns: ["title", "properties.pCost"],
        order: { "properties.pCost": "desc", due: "asc" },
        groups: ["properties.pStage", "priority"],
        refused: ["BAD_REQUEST", "USAGE_INVALID", "field 'mood' is invalid: unknown to 'tasks'"],
    });
});

test("read a list's filter words", async () => {
    // read lists, negations and emptiness as --where reads them
    expect(
        await listOptions({}, ["status:open,done", "-priority:low", "no:due"]).condition(),
    ).toEqual({
        AND: [
            { status: { in: ["open", "done"] } },
            { priority: { OR: [{ ne: "low" }, { isNull: true }] } },
            { due: { isNull: true } },
        ],
    });
});

test("write flags over the JSON of --input", async () => {
    const flags = flagsOf(FlagSet.method(task, "create"));

    expect(
        await flags.input(
            { title: "Ship it", priority: "high" },
            { title: "Draft", status: "open" },
        ),
    ).toEqual({
        title: "Ship it",
        status: "open",
        priority: "high",
    });
});

test("refuse a file outside its field's limits", async () => {
    // present a board with a cover, an image of at most 2 KiB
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
    const file = FlagSet.method(board, "update").flags.find(({ name }) => name === "cover-file");
    if (file === undefined) {
        throw new Error("the cover's file flag is missing");
    }

    expect([
        await refusal(() => CommandFlagSet.require(board, file, "notes.txt", "text/plain", 10)),
        await refusal(() => CommandFlagSet.require(board, file, "big.png", "image/png", 4096)),
        CommandFlagSet.require(board, file, "cover.png", "image/png", 1024),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '--cover-file' file 'notes.txt' is invalid: wrong file type 'text/plain'",
        ],
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '--cover-file' file 'big.png' is invalid: takes at most 2048 bytes",
        ],
        undefined,
    ]);
});

test("read rich text from a file or stdin", async () => {
    // write a note's body in a file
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
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-cli-text-");
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const path = join(directory, "body.md");
    await files.writeTextFile(path, "## Plan\n\n- ship");
    const set = FlagSet.method(note, "create");
    const flags = flagsOf(set);
    const read = (options: CommandCall["options"]) =>
        flags.readFiles(options, environment, TestCli.terminal());

    // take the file's text, and refuse a missing file, two texts and two readers of stdin
    expect({
        options: Object.keys(CommandFlagSet.options(set)),
        read: await read({ title: "Plan", "body-file": path }),
        missing: await refusal(() => read({ "body-file": "gone.md" })),
        twice: await refusal(() => read({ body: "ship", "body-file": path })),
        readers: await refusal(() => read({ input: "-", "body-file": "-" })),
    }).toEqual({
        options: ["title", "body", "body-file"],
        read: { title: "Plan", body: "## Plan\n\n- ship", "body-file": path },
        missing: [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '--body-file' file 'gone.md' is invalid: does not exist",
        ],
        twice: [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '--body-file' is invalid: must be given without '--body'",
        ],
        readers: [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '-' is invalid: only one option can read stdin",
        ],
    });
});

test("read properties by the names people gave them", async () => {
    // write two values, then compare one property with either of two options
    const given = { property: ["cost=12.5", "Stage=in review"] };
    const input = await flagsOf(FlagSet.method(task, "create")).input(given, { title: "Launch" });
    const conditions = await listFlags().condition({ property: ["Stage=Draft,In review"] });

    expect([input, conditions]).toEqual([
        { title: "Launch", properties: { pCost: 12.5, pStage: "oSecond" } },
        [{ "properties.pStage": { in: ["oFirst", "oSecond"] } }],
    ]);
});

test("refuse a property that does not fit", async () => {
    // read a value without a name, an unknown name, no number and no option
    const given = ["Cost", "Budget=3", "Cost=high", "Stage=Done"];
    const refused = given.map((each) => refusal(listFlags().parse({ property: [each] })));

    expect(await Promise.all(refused)).toEqual([
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "option '--property' value 'Cost' is invalid: must be 'name=value'",
        ],
        [
            "BAD_REQUEST",
            "USAGE_INVALID",
            "property 'Budget' is invalid: must be one of 'Cost', 'Stage'",
        ],
        ["BAD_REQUEST", "FLAG_INVALID", "option '--property Cost' is invalid: takes a number"],
        [
            "BAD_REQUEST",
            "FLAG_INVALID",
            "option '--property Stage' is invalid: takes 'oFirst (Draft)', 'oSecond (In review)'",
        ],
    ]);
});
