import { space } from "@destack/account/object";
import { expect, test, refusal } from "@destack/test";
import { principal, relation, union } from "@destack/access";
import { defineObject, field, FlagSet, presentable, RelationGraph } from "@destack/object";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { CommandFlagSet, ListOptions } from "./flag.ts";
import type { CommandCall } from "../command/command.ts";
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

/** Read a task's list flags as user-1, finding no one. */
function listFlags(): CommandFlagSet {
    return new CommandFlagSet(FlagSet.filter(task, RELATIONS), {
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
    });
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
        order: listOptions({ sort: "-due,title" }).order(),
        columns: listOptions({ fields: "title,status" }).columns(),
        refused: await refusal(() => listOptions({ fields: "title,mood" }).columns()),
    }).toEqual({
        where: {
            AND: [
                { due: { lt: Date.UTC(2026, 9, 9) } },
                { SEARCH: "ship" },
                { OR: [{ status: "open" }, { status: "done" }] },
            ],
        },
        order: { due: "desc", title: "asc" },
        columns: ["title", "status"],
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
            { NOT: { priority: "low" } },
            { due: { isNull: true } },
        ],
    });
});

test("write flags over the JSON of --input", async () => {
    const flags = new CommandFlagSet(FlagSet.method(task, "create"), listFlags().context);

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
