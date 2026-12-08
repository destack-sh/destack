import { TerminalSize } from "@destack/environment";
import { space } from "@destack/account/object";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    presentable,
    type ObjectLayout,
    type ObjectView,
} from "@destack/object";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TerminalFixture } from "../test/terminal.ts";
import { Frame } from "./frame.ts";

/** A card titled by its headline, with fields that sort before it. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
    scope: space,
    fields: {
        /** The card's headline. */
        headline: field.string(),
        /** The card's author. */
        author: field.string(),
        /** The card's body. */
        body: field.string(),
    },
    traits: [presentable({ title: "headline", color: true })],
});

test("order a type's fields", () => {
    expect(Frame.columns(card, { kind: "table" })).toEqual(["headline", "author", "body", "id"]);
});

/** Issues moving from todo through started to done, with an estimate and a due time. */
const issue = defineObject({
    name: "issue",
    plural: "issues",
    title: t`${plural(argument("count"), { one: "Issue", other: "Issues" })}`,
    scope: space,
    fields: {
        /** The issue's title. */
        title: field.string(),
        /** Where the issue stands. */
        state: field.state({
            initial: "todo",
            final: ["done"],
            transitions: {
                start: { from: ["todo"], to: "started", permission: "write" },
                finish: { from: ["started"], to: "done", permission: "write" },
            },
        }),
        /** The points the issue takes. */
        estimate: field.integer().optional(),
        /** When the issue is due. */
        dueAt: field
            .time()
            .labeled(t`Due at`)
            .optional(),
    },
    traits: [presentable({ title: "title" })],
});

/** The moment the tables draw at, 2026-11-19 12:00 UTC. */
const NOW = Date.UTC(2026, 10, 19, 12);

/** Where the tables draw: for nobody, in a space, at the moment. */
const CONTEXT = {
    subject: undefined,
    scope: "space-1",
    installation: undefined,
    moment: { now: NOW, timeZone: "UTC" },
};

/** Two cards as the space returns them. */
const cards = [
    { id: "card-1", headline: "Launch", author: "ada", body: "Write the post", color: null },
    { id: "card-2", headline: "Intel start", author: "grace", body: "Fix it", color: "red" },
];

test("show a table", () => {
    expect(
        new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map()).table(
            cards,
            Frame.columns(card, { kind: "table" }),
            card,
        ),
    ).toBe(
        [
            "  headline       author  body            id",
            "  ─────────────  ──────  ──────────────  ──────",
            "  Launch         ada     Write the post  card-1",
            "  ● Intel start  grace   Fix it          card-2",
            "",
            "  2 cards",
        ].join("\n"),
    );
});

test("show one object", () => {
    const [launch] = cards;
    expect({
        person: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map()).record(
            launch ?? {},
            card,
        ),
        program: new Frame(TerminalFixture.terminal(), CONTEXT, new Map()).record(
            launch ?? {},
            card,
        ),
    }).toEqual({
        person: ["  Launch  card-1", "", "  author  ada", "  body    Write the post"].join("\n"),
        program: "id\tcard-1\nheadline\tLaunch\nauthor\tada\nbody\tWrite the post\ncolor\t-",
    });
});

test("draw states", () => {
    // draw three issues at 80 columns, and every field at 40, where columns hide
    const issues = [
        {
            id: "issue-1",
            title: "Write the release notes for the beta and send them to every early user",
            state: "todo",
            estimate: 3,
            dueAt: NOW + 2 * 86_400_000,
            color: null,
        },
        {
            id: "issue-2",
            title: "Ship the beta",
            state: "started",
            estimate: 13,
            dueAt: Date.UTC(2026, 11, 24),
            color: null,
        },
        {
            id: "issue-3",
            title: "Tag v1",
            state: "done",
            estimate: null,
            dueAt: NOW - 3 * 3_600_000,
            color: null,
        },
    ];
    const every = ["title", "state", "estimate", "dueAt", "color", "id"];
    const narrow = TerminalFixture.terminal({ columns: 40, rows: 24 });

    expect({
        wide: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map())
            .table(issues, Frame.columns(issue, { kind: "table" }), issue)
            .split("\n"),
        narrow: new Frame(narrow, CONTEXT, new Map()).table(issues, every, issue).split("\n"),
    }).toEqual({
        wide: [
            "  title                                state      estimate  Due at       id",
            "  ───────────────────────────────────  ─────────  ────────  ───────────  ───────",
            "  Write the release notes for the be…  ○ todo            3  in 2 days    issue-1",
            "  Ship the beta                        ◐ started        13  Thu, Dec 24  issue-2",
            "  Tag v1                               ● done     –         3 hours ago  issue-3",
            "",
            "  3 issues",
        ],
        narrow: [
            "  title     state     id       …",
            "  ────────  ────────  ───────  ─",
            "  Write t…  ○ todo    issue-1  …",
            "  Ship th…  ◐ start…  issue-2  …",
            "  Tag v1    ● done    issue-3  …",
            "",
            "  3 issues",
        ],
    });
});

/** Steps of a call, nested under their parents, timed by a start and a duration in microseconds. */
const step = defineObject({
    name: "step",
    plural: "steps",
    title: t`${plural(argument("count"), { one: "Step", other: "Steps" })}`,
    scope: space,
    fields: {
        name: field.string(),
        span: field.string(),
        parent: field.string().optional(),
        state: field.enum(["queued", "running", "done"]),
        time: field.integer(),
        duration: field.integer(),
    },
    presentable: {
        title: "name",
        views: [
            {
                name: "tree",
                title: t`Tree`,
                layout: { kind: "tree", id: "span", parent: "parent" },
            },
            {
                name: "waterfall",
                title: t`Waterfall`,
                layout: {
                    kind: "timeline",
                    start: "time",
                    end: { duration: "duration" },
                    unit: "microsecond",
                },
            },
        ],
    },
});

/** A call's steps: the request, its read and its write, the write still running. */
const steps = [
    {
        id: "s1",
        name: "request",
        span: "a",
        parent: null,
        state: "done",
        time: 0,
        duration: 40_000,
    },
    { id: "s2", name: "read", span: "b", parent: "a", state: "done", time: 2000, duration: 8000 },
    {
        id: "s3",
        name: "write",
        span: "c",
        parent: "a",
        state: "running",
        time: 12_000,
        duration: 20_000,
    },
    {
        id: "s4",
        name: "commit",
        span: "d",
        parent: "c",
        state: "queued",
        time: 30_000,
        duration: 1000,
    },
];

test("draw steps as a tree", () => {
    const tree = viewOf({ kind: "tree", id: "span", parent: "parent" });

    expect({
        person: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map()).draw(
            steps,
            tree,
            step,
        ),
        program: new Frame(TerminalFixture.terminal(), CONTEXT, new Map()).draw(steps, tree, step),
    }).toEqual({
        person: [
            "  request       done     s1",
            "  ├─ read       done     s2",
            "  └─ write      running  s3",
            "     └─ commit  queued   s4",
            "",
            "  4 steps",
        ].join("\n"),
        program: ["0\ta\trequest", "1\tb\tread", "1\tc\twrite", "2\td\tcommit"].join("\n"),
    });
});

test("draw a waterfall", () => {
    const timeline = viewOf({
        kind: "timeline",
        start: "time",
        end: { duration: "duration" },
        unit: "microsecond",
    });

    expect(
        new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map())
            .draw(steps, timeline, step)
            .split("\n"),
    ).toEqual([
        "                0             10ms          20ms          30ms       40ms",
        "                ┬─────────────┬─────────────┬─────────────┬─────────────┬",
        "  request       █████████████████████████████████████████████████████████   40ms",
        "  ├─ read         ████████████▎                                            8.0ms",
        "  └─ write                       ████████████████████████████▋              20ms",
        "     └─ commit                                            ██▏              1.0ms",
        "",
        "  4 steps over 40ms · 4 on the critical path",
    ]);
});

/** Log records of a space: a severity, a name and attributes, timed in microseconds. */
const record = defineObject({
    name: "record",
    plural: "records",
    title: t`${plural(argument("count"), { one: "Record", other: "Records" })}`,
    scope: space,
    storage: {
        kind: "events",
        flush: { maxAge: { hours: 1 }, maxRows: 1000 },
        retention: { days: 30 },
        delivery: "at-most-once",
    },
    fields: {
        severity: field.integer({
            9: { title: t.context("option")`INFO` },
            17: { title: t.context("option")`ERROR` },
        }),
        name: field.string(),
        attributes: field.json(schema.record(schema.string(), schema.json())),
        data: field.json(schema.object({})),
    },
    presentable: { title: "name" },
});

/** A save's records, newest first as a feed reads them: a sync, its serve and a failed link. */
const records = [
    {
        id: "r3",
        time: (NOW + 1250) * 1000,
        severity: 17,
        name: "destack.bundle.link",
        attributes: { "destack.id": "site", message: "missing export" },
    },
    {
        id: "r2",
        time: (NOW + 40) * 1000 + 7,
        severity: 9,
        name: "destack.checkout.served",
        attributes: {},
    },
    {
        id: "r1",
        time: NOW * 1000,
        severity: 9,
        name: "destack.checkout.sync",
        attributes: {
            "destack.checkout.changed": ["src/view/page/missing.tsx"],
            isInstalling: false,
        },
    },
];

test("draw a feed", () => {
    const feed = { ...viewOf({ kind: "feed" }), fields: ["severity", "name", "attributes"] };

    expect({
        person: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map())
            .draw(records, feed, record)
            .split("\n"),
        program: new Frame(TerminalFixture.terminal(), CONTEXT, new Map())
            .draw(records, feed, record)
            .split("\n"),
        derived: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map())
            .draw(records.slice(0, 1), viewOf({ kind: "feed" }), record)
            .split("\n"),
    }).toEqual({
        // write the title and card fields when the view names none
        derived: ["12:00:01.250 destack.bundle.link ERROR", "", "  1 record"],
        // write oldest first, the severities padded, attributes as key=value, never cut
        person: [
            '12:00:00.000 INFO  destack.checkout.sync destack.checkout.changed=["src/view/page/missing.tsx"] isInstalling=false',
            "12:00:00.040 INFO  destack.checkout.served",
            '12:00:01.250 ERROR destack.bundle.link destack.id=site message="missing export"',
            "",
            "  3 records",
        ],
        program: [
            '2026-11-19T12:00:00.000Z\t9\tdestack.checkout.sync\t{"destack.checkout.changed":["src/view/page/missing.tsx"],"isInstalling":false}',
            "2026-11-19T12:00:00.040Z\t9\tdestack.checkout.served\t{}",
            '2026-11-19T12:00:01.250Z\t17\tdestack.bundle.link\t{"destack.id":"site","message":"missing export"}',
        ],
    });
});

test("draw a board", () => {
    const board = viewOf({ kind: "board" }, "state");

    expect({
        person: new Frame(TerminalFixture.terminal(TerminalSize.VT100), CONTEXT, new Map()).draw(
            steps,
            board,
            step,
        ),
        program: new Frame(TerminalFixture.terminal(), CONTEXT, new Map()).draw(steps, board, step),
    }).toEqual({
        person: [
            "  queued 1                  running 1                 done 2",
            "  commit                    write                     request",
            "  d · c                     c · a                     a",
            "                                                      read",
            "                                                      b · a",
        ].join("\n"),
        program: ["queued\tcommit", "running\twrite", "done\trequest", "done\tread"].join("\n"),
    });
});

test("draw a calendar", () => {
    // place three issues: one due three hours ago, two due in two days
    const rows = [
        {
            id: "issue-1",
            title: "Write the release notes",
            state: "todo",
            estimate: 3,
            dueAt: NOW + 2 * 86_400_000,
            color: null,
        },
        {
            id: "issue-2",
            title: "Ship the beta",
            state: "started",
            estimate: 13,
            dueAt: NOW + 2 * 86_400_000,
            color: null,
        },
        {
            id: "issue-3",
            title: "Tag v1",
            state: "done",
            estimate: null,
            dueAt: NOW - 3 * 3_600_000,
            color: null,
        },
    ];
    const calendar = viewOf({ kind: "calendar", by: "dueAt" });
    const window = { start: Date.UTC(2026, 10, 1), end: Date.UTC(2026, 11, 1) };
    const draw = (size: TerminalSize) =>
        new Frame(TerminalFixture.terminal(size), CONTEXT, new Map())
            .draw(rows, calendar, issue, window)
            .split("\n");

    expect({ wide: draw(TerminalSize.VT100), narrow: draw({ columns: 40, rows: 24 }) }).toEqual({
        wide: [
            "  November 2026         │ Thu, Nov 19",
            "  Su Mo Tu We Th Fr Sa  │   Tag v1                   ● done     –   issue-3",
            "   1  2  3  4  5  6  7  │ Sat, Nov 21",
            "   8  9 10 11 12 13 14  │   Write the release notes  ○ todo      3  issue-1",
            "  15 16 17 18 19 20 21  │   Ship the beta            ◐ started  13  issue-2",
            "  22 23 24 25 26 27 28  │",
            "  29 30                 │",
            "",
            "  3 issues",
        ],
        narrow: [
            "  November 2026",
            "  Su Mo Tu We Th Fr Sa",
            "   1  2  3  4  5  6  7",
            "   8  9 10 11 12 13 14",
            "  15 16 17 18 19 20 21",
            "  22 23 24 25 26 27 28",
            "  29 30",
            "",
            "  Thu, Nov 19",
            "    Tag v1        ● done     –   issue-3",
            "  Sat, Nov 21",
            "    Write the r…  ○ todo      3  issue-1",
            "    Ship the be…  ◐ started  13  issue-2",
            "",
            "  3 issues",
        ],
    });
});

/** Write a view drawing a layout, grouped by a field when given. */
function viewOf(layout: ObjectLayout, groupBy?: string): ObjectView {
    return {
        name: layout.kind,
        title: t`View`,
        layout,
        ...(groupBy === undefined ? {} : { groupBy: [groupBy], hasEmptyGroups: true }),
    };
}

test("draw groups inside groups", () => {
    // group tickets by their state, then by their kind
    const ticket = defineObject({
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "Ticket", other: "Tickets" })}`,
        scope: space,
        fields: {
            title: field.string(),
            state: field.enum(["open", "closed"]),
            kind: field.enum(["bug", "chore"]),
        },
        traits: [presentable({ title: "title" })],
    });
    const tickets = [
        { id: "t1", title: "Fix the login", state: "open", kind: "bug" },
        { id: "t2", title: "Bump the deps", state: "open", kind: "chore" },
        { id: "t3", title: "Fix the logout", state: "closed", kind: "bug" },
    ];
    const draw = (kind: "list" | "board", size?: TerminalSize) =>
        new Frame(TerminalFixture.terminal(size), CONTEXT, new Map())
            .draw(tickets, { ...viewOf({ kind }), groupBy: ["state", "kind"] }, ticket)
            .split("\n");

    expect({
        list: draw("list", TerminalSize.VT100),
        board: draw("board", TerminalSize.VT100),
        program: draw("board"),
    }).toEqual({
        // head each state's kinds under it, and write both keys for a program
        list: [
            "  open 2",
            "    bug 1",
            "      Fix the login   t1",
            "    chore 1",
            "      Bump the deps   t2",
            "  closed 1",
            "    bug 1",
            "      Fix the logout  t3",
            "",
            "  3 tickets",
        ],
        board: [
            "  open 2                                 closed 1",
            "  bug 1                                  bug 1",
            "  Fix the login                          Fix the logout",
            "  chore 1",
            "  Bump the deps",
        ],
        program: [
            "open\tbug\tFix the login",
            "open\tchore\tBump the deps",
            "closed\tbug\tFix the logout",
        ],
    });
});
