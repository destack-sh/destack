import { TerminalSize } from "@destack/environment";
import { space, user } from "@destack/account/object";
import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    approval,
    defineObject,
    field,
    numbered,
    presentable,
    RICH_TEXT,
    type ObjectDisplay,
    type ObjectType,
    Layout,
    timed,
    RelationGraph,
    shareable,
    tag,
    tagging,
} from "@destack/object";
import { type JsonObject, nth, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestCli } from "../test/cli.ts";
import { Frame, type Referenced, References, type ReferencedObjects } from "./frame.ts";
import { Terminal } from "./terminal.ts";

/** A card titled by its headline, with fields that sort before it. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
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

/** A remark without a title, its card a person and rich text. */
const remark = defineObject({
    name: "remark",
    plural: "remarks",
    title: t`${plural(argument("count"), { one: "remark", other: "remarks" })}`,
    scope: space,
    fields: {
        /** Who wrote the remark. */
        writer: field.subject(),
        /** The remark's text. */
        text: field.text(RICH_TEXT),
    },
    traits: [presentable({ card: ["writer", "text"] })],
});

test("order a type's fields", () => {
    expect([
        Frame.columns(card, { kind: "table" }),
        Frame.columns(remark, { kind: "table" }),
    ]).toEqual([
        ["headline", "author", "body", "id"],
        ["writer", "text", "id"],
    ]);
});

/** Issues moving from todo through started to done, with an estimate and a due time. */
const issue = defineObject({
    name: "issue",
    plural: "issues",
    title: t`${plural(argument("count"), { one: "issue", other: "issues" })}`,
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
            .labeled(t`due at`)
            .optional(),
    },
    traits: [presentable({ title: "title" })],
});

/** The moment the tables draw at, 2026-11-19 12:00 UTC. */
const NOW = Date.UTC(2026, 10, 19, 12);

/** The relations of the drawn types. */
const RELATIONS = new RelationGraph([]);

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
    // draw it for a person with heads, and for a program without them
    const table = layoutOf({ kind: "table" });
    const drawn = [TestCli.terminal(TerminalSize.VT100), TestCli.terminal()].map((terminal) =>
        new Frame(terminal, CONTEXT, new Map(), RELATIONS, {}).draw(cards, table, card),
    );
    expect(drawn).toEqual([
        [
            "     Headline      Author   Body",
            "     Launch        ada      Write the post",
            "  ●  Intel start   grace    Fix it",
            "",
            "     2 cards",
        ].join("\n"),
        ["Launch\tada\tWrite the post\tcard-1", "Intel start\tgrace\tFix it\tcard-2"].join("\n"),
    ]);
});

test("tell how to add the first object", () => {
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        new Map(),
        RELATIONS,
        {},
    );
    const idea = defineObject(
        {
            name: "idea",
            plural: "ideas",
            title: t`${plural(argument("count"), { one: "idea", other: "ideas" })}`,
            scope: space,
            fields: {
                /** The idea's headline. */
                headline: field.string(),
            },
        },
        (method) => ({ create: method.create({ fields: ["headline"] }) }),
    );

    // tell it where people create them, unless a filter hides them
    expect([
        frame.empty(idea, "idea", false),
        frame.empty(idea, "idea", true),
        frame.empty(card, "card", false),
    ]).toEqual([
        "     No ideas yet\n  →  destack idea new",
        "     No ideas match this filter",
        "     No cards yet",
    ]);
});

test("report an object by the identifier people use", () => {
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        new Map(),
        RELATIONS,
        {},
    );
    const ticket = defineObject(
        {
            name: "ticket",
            plural: "tickets",
            title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
            scope: space,
            fields: { title: field.string() },
            traits: [
                presentable({ title: "title" }),
                numbered({ defaultKey: "TICKET", identifier: "live" }),
            ],
        },
        (method) => ({ create: method.create(), delete: method.delete() }),
    );
    const numberedRow = { id: "ticket-1", number: 2, identifier: "TICKET-2", title: "Ship" };

    expect([
        frame.receipt("create", ticket, numberedRow, undefined),
        frame.receipt("delete", ticket, { title: "Ship" }, "ticket-1"),
        frame.receipt("delete", ticket, {}, "ticket-1"),
    ]).toEqual(["  ✓  “Ship” created   TICKET-2", "  ✓  “Ship” deleted", "  ✓  Ticket deleted"]);
});

test("draw objects by their number and time", () => {
    // declare copies with a number, which their time names where they have no title
    const copy = defineObject(
        {
            name: "copy",
            plural: "copies",
            title: t`${plural(argument("count"), { one: "copy", other: "copies" })}`,
            scope: space,
            fields: {
                title: field.string().optional(),
                reason: field.string(),
                note: field.string().optional(),
                madeAt: field.time(),
            },
            traits: [
                presentable({ title: "title", time: "madeAt", card: ["reason", "note"] }),
                numbered({}),
            ],
        },
        (method) => ({ create: method.create() }),
    );
    const note = "Before the long trip along the coast, with every photo";
    const rows = [
        { id: "copy-3", number: 12, title: null, reason: "Hourly", note, madeAt: NOW },
        { id: "copy-2", number: 11, title: "Trip", reason: "Manual", madeAt: NOW - 5000 },
        { id: "copy-1", number: 9, title: null, reason: "Hourly", madeAt: NOW - 1000 },
        { id: "copy-0", number: 8, title: null, reason: "Hourly", madeAt: NOW - 86_400_000 },
    ];
    const frame = new Frame(
        TestCli.terminal({ columns: 60, rows: 24 }),
        CONTEXT,
        new Map(),
        RELATIONS,
        {},
    );
    const named = layoutOf({ kind: "table", fields: ["title", "note"] });

    // hide the note that does not fit, unless a person names it, and tell a new one by its time
    expect({
        table: frame.draw(rows, layoutOf({ kind: "table" }), copy).split("\n"),
        list: frame.draw(rows, layoutOf({ kind: "list" }), copy).split("\n"),
        named: frame.draw(rows, named, copy).split("\n"),
        titled: frame.receipt("create", copy, nth(rows, 1), undefined, copy, "Work"),
        untitled: frame.receipt("create", copy, nth(rows, 3), undefined, copy, "Work"),
    }).toEqual({
        table: [
            "     ID    Title   Made at           Reason",
            "     #12           today 12:00       Hourly",
            "     #11   Trip    today 11:59:55    Manual",
            "     #9            today 11:59:59    Hourly",
            "     #8            yesterday 12:00   Hourly",
            "",
            "     4 copies   1 more column",
        ],
        list: [
            "     #12          today 12:00       Hourly",
            "     #11   Trip   today 11:59:55    Manual",
            "     #9           today 11:59:59    Hourly",
            "     #8           yesterday 12:00   Hourly",
            "",
            "     4 copies",
        ],
        named: [
            "     Title             Note",
            "     today 12:00       Before the long trip along the coast…",
            "     Trip",
            "     today 11:59",
            "     yesterday 12:00",
            "",
            "     4 copies",
        ],
        titled: "  ✓  “Trip” created   #11   today 11:59   Work",
        untitled: "  ✓  Copy created   #8   yesterday 12:00   Work",
    });
});

test("show what an edit replaced", () => {
    // leave out the editor, which the store writes
    const terminal = TestCli.terminal(TerminalSize.VT100);
    const frame = new Frame(terminal, CONTEXT, new Map(), RELATIONS, {});
    const headline = defineObject({
        name: "headline",
        plural: "headlines",
        title: t`${plural(argument("count"), { one: "headline", other: "headlines" })}`,
        scope: space,
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [presentable({ title: "title" })],
    });
    const updatedBy = principal.user.reference("universe", "user-2");
    const author = principal.user.reference("universe", "user-1");
    const before = { id: "headline-1", title: "Ship", updatedBy: author };

    expect([
        frame.changes(headline, before, { ...before, title: "Launch", updatedBy }),
        frame.changes(headline, before, { ...before, updatedBy }),
    ]).toEqual(["     Title   Ship → Launch", ""]);
});

test("show what a method answers", () => {
    // draw an empty list, a list with a reference and an absent value, and one value
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        new Map(),
        RELATIONS,
        {},
    );
    const inviter = principal.user.reference("universe", "user-1");
    const items = [
        { title: "Desk", inviter, purpose: null, createdAt: 5 },
        { title: "Hall", inviter, purpose: "Plan it", createdAt: 6 },
    ];
    expect([frame.answer({ items: [] }), frame.answer({ items }), frame.answer("nora")]).toEqual([
        "     Nothing found",
        [
            "     Title        Desk",
            "     Inviter      user-1",
            "     Created at   5",
            "",
            "     Title        Hall",
            "     Inviter      user-1",
            "     Purpose      Plan it",
            "     Created at   6",
        ].join("\n"),
        "     nora",
    ]);
});

test("show one object", () => {
    const terminal = TestCli.terminal(TerminalSize.VT100);
    const frame = new Frame(terminal, CONTEXT, new Map(), RELATIONS, {});

    expect(frame.record(cards[0] ?? {}, card)).toBe(
        ["     Launch   card-1", "", "     Author   ada", "     Body     Write the post"].join(
            "\n",
        ),
    );
});

test("show what an object has: its project, rank and tags", () => {
    // declare a chore in a project people know by its key, with tags
    const project = defineObject({
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        fields: { name: field.string(), key: field.string() },
        traits: [presentable({ title: "name" })],
        key: { on: "key" },
    });
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: {
            title: field.string(),
            rank: field.integer({ 0: { title: t`No rank` }, 1: { title: t`Urgent` } }),
            project: field.reference(project).optional(),
            due: field.date().optional(),
        },
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        traits: [shareable({}), presentable({ title: "title", card: ["rank", "project", "due"] })],
    });
    const soon = { id: "tag-1", name: "Soon", color: "red" };
    const garden = { id: "project-1", name: "Garden", key: "GRDN" };
    const references: ReferencedObjects = new Map([
        ["project", new Map([[garden.id, referencedOf(project, garden)]])],
        ["tags", new Map([[soon.id, referencedOf(tag, soon)]])],
    ]);
    const byParent = new Map([["chore-1", [tag.reference("space-1", soon.id)]]]);
    const attached = [{ attachment: "taggings", name: "tags", byParent }];
    const relations = new RelationGraph([project, chore]);
    const terminal = TestCli.terminal(TerminalSize.VT100);
    const frame = new Frame(terminal, CONTEXT, references, relations, {}, attached);
    const reference = project.reference("space-1", garden.id);
    const plant = { id: "chore-1", title: "Plant", rank: 1, project: reference, due: null };
    const water = { id: "chore-2", title: "Water", rank: 0, project: reference, due: null };

    // leave out a rank of zero, and in lists the fields no row has
    expect([
        frame.record(plant, chore),
        frame.record(water, chore),
        frame.draw(
            [plant, water],
            { name: "list", title: "List", display: { kind: "list" } },
            chore,
        ),
        new Frame(TestCli.terminal(), CONTEXT, references, relations, {}, attached).table(
            [plant, water],
            ["title", "taggings"],
            chore,
        ),
    ]).toEqual([
        [
            "     Plant   chore-1",
            "",
            "     Rank      Urgent",
            "     Project   Garden  GRDN",
            "     Tags      ● Soon",
        ].join("\n"),
        ["     Water   chore-2", "", "     Project   Garden  GRDN"].join("\n"),
        [
            "     Plant   ● Soon   Urgent   GRDN",
            "     Water                     GRDN",
            "",
            "     2 chores",
        ].join("\n"),
        "Plant\tSoon\nWater\t-",
    ]);
});

test("list the people a value of a related object refers to", () => {
    // declare a project led by who wrote its last report
    const project = defineObject({
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: space,
        fields: { lead: field.rollup("last", "reports", { column: "writer", by: "createdAt" }) },
    });
    const report = defineObject({
        name: "report",
        plural: "reports",
        title: t`${plural(argument("count"), { one: "report", other: "reports" })}`,
        scope: space,
        fields: { project: field.reference(project), writer: field.subject() },
    });
    const ada = principal.user.reference("universe", "user-1");
    const rows = [{ id: "project-1", lead: ada }];

    expect(References.rows(project, rows, new RelationGraph([project, report]))).toEqual([
        {
            column: "lead",
            packageId: ada.packageId,
            type: "user",
            ids: new Map([["user-1", "universe"]]),
            isKey: false,
        },
    ]);
});

test("show the managers who approve by their space", () => {
    // write an approval as the server lists it
    const managers = { ...space.reference("account-1", "space-1"), relation: "manage" };
    const rows = [{ id: "approval-1", approver: managers, state: "requested" }];
    const read = References.rows(approval, rows, RELATIONS);

    // read the space, then draw it by its address
    const found = { type: space, row: { id: "space-1" }, address: "@ada/work" };
    const references = new Map([["approver", new Map([["space-1", found]])]]);
    const terminal = TestCli.terminal(TerminalSize.VT100);
    const frame = new Frame(terminal, CONTEXT, references, RELATIONS, {});
    const columns = Frame.columns(approval, { kind: "table", fields: ["approver"] });
    expect(read).toEqual([
        {
            column: "approver",
            packageId: managers.packageId,
            type: "space",
            ids: new Map([["space-1", "account-1"]]),
            isKey: false,
        },
    ]);
    expect(frame.table(rows, columns, approval)).toBe("@ada/work");
});

test("show a person by their address", () => {
    // write a memo owned by a person whose address the frame knows
    const memo = defineObject({
        name: "memo",
        plural: "memos",
        title: t`${plural(argument("count"), { one: "memo", other: "memos" })}`,
        scope: space,
        fields: { title: field.string(), owner: field.subject() },
        traits: [presentable({ title: "title" })],
    });
    const ada = principal.user.reference("universe", "user-1");
    const references = new Map([
        ["owner", new Map([[ada.id, { type: user, row: { id: ada.id }, address: "@ada" }]])],
    ]);
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        references,
        RELATIONS,
        {},
    );

    expect(frame.record({ id: "memo-1", title: "Plan", owner: ada }, memo)).toEqual(
        ["     Plan   memo-1", "", "     Owner   @ada"].join("\n"),
    );
});

test("show rich text whole below the fields", () => {
    // write a note with a heading and a list in its body, mentioning a card and a person,
    //  then embedding the card
    const launch = card.reference("space-1", "card-1");
    const ada = principal.user.reference("universe", "user-1");
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string(), body: field.text(RICH_TEXT) },
        traits: [presentable({ title: "title" })],
    });
    const row = {
        id: "note-1",
        title: "Garden",
        body: [
            { node: { type: "heading", value: { level: 2, isToggle: false }, depth: 0 } },
            { text: "Seeds" },
            { node: { type: "list", value: { style: "bullet" }, depth: 0 } },
            { text: "tomato for " },
            { node: { type: "mention", value: launch } },
            { text: " with " },
            { node: { type: "mention", value: ada } },
            {
                node: {
                    type: "embed",
                    value: { object: launch, layout: null, width: null, align: "start" },
                    depth: 0,
                },
            },
        ],
    };
    const references = new Map([
        [
            "body",
            new Map([
                [launch.id, { type: card, row: cards[0] ?? {}, address: undefined }],
                [ada.id, { type: user, row: { id: ada.id }, address: "@ada" }],
            ]),
        ],
    ]);
    const person = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        references,
        RELATIONS,
        {},
    );

    // lay the body out as it reads
    expect({
        person: person.record(row, note),
        empty: person.record({ id: "note-2", title: "Empty", body: [] }, note),
    }).toEqual({
        person: [
            "     Garden   note-1",
            "",
            "     Body",
            "     Seeds",
            "     ─────",
            "       • tomato for @Launch with @ada",
            "",
            "     Launch",
        ].join("\n"),
        empty: "     Empty   note-2\n",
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
    const table = layoutOf({ kind: "table" });
    const narrow = TestCli.terminal({ columns: 40, rows: 24 });

    expect({
        wide: new Frame(TestCli.terminal(TerminalSize.VT100), CONTEXT, new Map(), RELATIONS, {})
            .draw(issues, table, issue)
            .split("\n"),
        narrow: new Frame(narrow, CONTEXT, new Map(), RELATIONS, {})
            .draw(issues, table, issue)
            .split("\n"),
    }).toEqual({
        wide: [
            "     Title                                                    State     Estimate",
            "  ○  Write the release notes for the beta and send them to…   todo             3",
            "  ◐  Ship the beta                                            started         13",
            "  ●  Tag v1                                                   done",
            "",
            "     3 issues   1 more column",
        ],
        narrow: [
            "     Title                       State",
            "  ○  Write the release notes …   todo",
            "  ◐  Ship the beta               started",
            "  ●  Tag v1                      done",
            "",
            "     3 issues   2 more columns",
        ],
    });
});

/** Steps of a call, nested under their parents, from a start for microseconds. */
const step = defineObject({
    name: "step",
    plural: "steps",
    title: t`${plural(argument("count"), { one: "step", other: "steps" })}`,
    scope: space,
    fields: {
        name: field.string(),
        span: field.string(),
        parent: field.string().optional().references("span"),
        state: field.enum(["queued", "running", "done"]),
        time: field.time(),
        duration: field.duration("microsecond"),
    },
    traits: [timed({ start: "time", duration: "duration" }), presentable({ title: "name" })],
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
    { id: "s2", name: "read", span: "b", parent: "a", state: "done", time: 2, duration: 8000 },
    {
        id: "s3",
        name: "write",
        span: "c",
        parent: "a",
        state: "running",
        time: 12,
        duration: 20_000,
    },
    {
        id: "s4",
        name: "commit",
        span: "d",
        parent: "c",
        state: "queued",
        time: 30,
        duration: 1000,
    },
];

test("draw a list of steps nested under their parents", () => {
    const tree = { ...layoutOf({ kind: "list" }), children: "tree" as const };

    expect({
        person: new Frame(
            TestCli.terminal(TerminalSize.VT100),
            CONTEXT,
            new Map(),
            RELATIONS,
            {},
        ).draw(steps, tree, step),
        program: new Frame(TestCli.terminal(), CONTEXT, new Map(), RELATIONS, {}).draw(
            steps,
            tree,
            step,
        ),
    }).toEqual({
        person: [
            "     request        done",
            "     ├─ read        done",
            "     └─ write       running",
            "        └─ commit   queued",
            "",
            "     4 steps",
        ].join("\n"),
        program: ["0\ts1\trequest", "1\ts2\tread", "1\ts3\twrite", "2\ts4\tcommit"].join("\n"),
    });
});

test("draw a waterfall", () => {
    const timeline = layoutOf({ kind: "timeline" });

    expect(
        new Frame(TestCli.terminal(TerminalSize.VT100), CONTEXT, new Map(), RELATIONS, {})
            .draw(steps, timeline, step)
            .split("\n"),
    ).toEqual([
        "                    0            10ms         20ms         30ms      40ms",
        "                    ┬────────────┬────────────┬────────────┬────────────┬",
        "     request        █████████████████████████████████████████████████████   40ms",
        "     ├─ read          ███████████▎                                           8ms",
        "     └─ write                      ███████████████████████████▍             20ms",
        "        └─ commit                                          ██▏               1ms",
        "",
        "     4 steps over 40ms · 4 on the critical path",
    ]);
});

/** Log records of a space: a severity, a name and attributes, timed in microseconds. */
const record = defineObject({
    name: "record",
    plural: "records",
    title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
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
    traits: [presentable({ title: "name" })],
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
    const feed = { ...layoutOf({ kind: "feed" }), fields: ["severity", "name", "attributes"] };

    expect({
        person: new Frame(TestCli.terminal(TerminalSize.VT100), CONTEXT, new Map(), RELATIONS, {})
            .draw(records, feed, record)
            .split("\n"),
        program: new Frame(TestCli.terminal(), CONTEXT, new Map(), RELATIONS, {})
            .draw(records, feed, record)
            .split("\n"),
        derived: new Frame(TestCli.terminal(TerminalSize.VT100), CONTEXT, new Map(), RELATIONS, {})
            .draw(records.slice(0, 1), layoutOf({ kind: "feed" }), record)
            .split("\n"),
    }).toEqual({
        // write the title and card fields when the layout names none
        derived: ["     today 12:00:01.250 destack.bundle.link ERROR", "", "     1 record"],
        // write oldest first, the severities padded, attributes as key=value, never cut
        person: [
            '     today 12:00:00.000 INFO  destack.checkout.sync destack.checkout.changed=["src/view/page/missing.tsx"] isInstalling=false',
            "     today 12:00:00.040 INFO  destack.checkout.served",
            '     today 12:00:01.250 ERROR destack.bundle.link destack.id=site message="missing export"',
            "",
            "     3 records",
        ],
        program: [
            '2026-11-19T12:00:00.000Z\t9\tdestack.checkout.sync\t{"destack.checkout.changed":["src/view/page/missing.tsx"],"isInstalling":false}',
            "2026-11-19T12:00:00.040Z\t9\tdestack.checkout.served\t{}",
            '2026-11-19T12:00:01.250Z\t17\tdestack.bundle.link\t{"destack.id":"site","message":"missing export"}',
        ],
    });
});

test("draw a board", () => {
    const board = layoutOf({ kind: "board" }, "state");

    expect({
        person: new Frame(
            TestCli.terminal(TerminalSize.VT100),
            CONTEXT,
            new Map(),
            RELATIONS,
            {},
        ).draw(steps, board, step),
        program: new Frame(TestCli.terminal(), CONTEXT, new Map(), RELATIONS, {}).draw(
            steps,
            board,
            step,
        ),
    }).toEqual({
        person: [
            "     queued 1                 running 1                done 2",
            "     commit                   write                    request",
            "     d · c                    c · a                    a",
            "",
            "                                                       read",
            "                                                       b · a",
        ].join("\n"),
        program: [
            "queued\ts4\tcommit",
            "running\ts3\twrite",
            "done\ts1\trequest",
            "done\ts2\tread",
        ].join("\n"),
    });
});

test("paint only the values whose tone an object meets", () => {
    // declare disks whose use warns at 80 and is a problem at 95
    const disk = defineObject({
        name: "disk",
        plural: "disks",
        title: t`${plural(argument("count"), { one: "disk", other: "disks" })}`,
        scope: space,
        fields: { title: field.string(), used: field.integer() },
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

    // draw them on a terminal with colour
    const running = TestCli.process({ COLORTERM: "truecolor" }, testHost(), {
        terminal: TerminalSize.VT100,
    });
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const frame = new Frame(terminal, CONTEXT, new Map(), RELATIONS, {});
    const painted = [50, 80, 95].map((used) =>
        frame
            .cells(disk, { id: "disk-1", title: "Data", used }, ["title", "used"])
            .map((cell) => cell.paint(cell.text)),
    );

    expect(painted).toEqual([
        [terminal.style("bold", "Data"), "50"],
        [terminal.style("bold", "Data"), terminal.swatch("yellow", "80")],
        [terminal.style("bold", "Data"), terminal.swatch("red", "95")],
    ]);
});

test("run a title over the empty columns after it", () => {
    // declare parcels with a sender, which one of them lacks
    const parcel = defineObject({
        name: "parcel",
        plural: "parcels",
        title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
        scope: space,
        fields: { title: field.string(), sender: field.string().optional() },
        traits: [presentable({ title: "title", card: ["sender"] })],
    });
    const rows = [
        { id: "parcel-1", title: "Books for the reading room", sender: "Library" },
        { id: "parcel-2", title: "Chairs for the reading room" },
    ];

    // draw them in a narrow terminal
    const running = TestCli.process({}, testHost(), { terminal: { columns: 44, rows: 24 } });
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const frame = new Frame(terminal, CONTEXT, new Map(), RELATIONS, {});
    const drawn = Bun.stripANSI(frame.draw(rows, layoutOf({ kind: "list" }), parcel));

    expect(drawn.split("\n")).toEqual([
        "     Books for the reading room   Library",
        "     Chairs for the reading room",
        "",
        "     2 parcels",
    ]);
});

test("draw a list without groups", () => {
    const list = layoutOf({ kind: "list" });

    expect(
        new Frame(TestCli.terminal(), CONTEXT, new Map(), RELATIONS, {})
            .draw(steps, list, step)
            .split("\n"),
    ).toEqual(["s1\trequest", "s2\tread", "s3\twrite", "s4\tcommit"]);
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
    const calendar = layoutOf({ kind: "calendar", by: "dueAt" });
    const window = { start: Date.UTC(2026, 10, 1), end: Date.UTC(2026, 11, 1) };
    const draw = (size: TerminalSize) =>
        new Frame(TestCli.terminal(size), CONTEXT, new Map(), RELATIONS, {})
            .draw(rows, calendar, issue, window)
            .split("\n");

    expect({ wide: draw(TerminalSize.VT100), narrow: draw({ columns: 40, rows: 24 }) }).toEqual({
        wide: [
            "     November 2026         │    Thu, Nov 19",
            "     Su Mo Tu We Th Fr Sa  │ ●  Tag v1                    done",
            "      1  2  3  4  5  6  7  │    Sat, Nov 21",
            "      8  9 10 11 12 13 14  │ ○  Write the release notes   todo       3",
            "     15 16 17 18 19 20 21  │ ◐  Ship the beta             started   13",
            "     22 23 24 25 26 27 28  │",
            "     29 30                 │",
            "",
            "     3 issues",
        ],
        narrow: [
            "     November 2026",
            "     Su Mo Tu We Th Fr Sa",
            "      1  2  3  4  5  6  7",
            "      8  9 10 11 12 13 14",
            "     15 16 17 18 19 20 21",
            "     22 23 24 25 26 27 28",
            "     29 30",
            "",
            "     Thu, Nov 19",
            "  ●  Tag v1                 done",
            "",
            "     Sat, Nov 21",
            "  ○  Write the release n…   todo       3",
            "  ◐  Ship the beta          started   13",
            "",
            "     3 issues",
        ],
    });
});

/** Write a layout of a display, grouped by a field when given. */
function layoutOf(display: ObjectDisplay, groupBy?: string): Layout {
    return Layout.of({
        name: display.kind,
        title: t`View`,
        display,
        ...(groupBy === undefined ? {} : { groupBy: [groupBy], hasEmptyGroups: true }),
    });
}

test("draw groups inside groups", () => {
    // group tickets by their state, then by their kind
    const ticket = defineObject({
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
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
        new Frame(TestCli.terminal(size), CONTEXT, new Map(), RELATIONS, {})
            .draw(
                tickets,
                Layout.of({
                    name: kind,
                    title: t`View`,
                    display: { kind },
                    groupBy: ["state", "kind"],
                }),
                ticket,
            )
            .split("\n");

    expect({
        list: draw("list", TerminalSize.VT100),
        board: draw("board", TerminalSize.VT100),
        program: draw("board"),
    }).toEqual({
        // head each state's kinds under it, and write both keys for a program
        list: [
            "     open 2",
            "       bug 1",
            "       Fix the login",
            "       chore 1",
            "       Bump the deps",
            "",
            "     closed 1",
            "       bug 1",
            "       Fix the logout",
            "",
            "     3 tickets",
        ],
        board: [
            "     open 2                               closed 1",
            "     bug 1                                bug 1",
            "     Fix the login                        Fix the logout",
            "",
            "     chore 1",
            "     Bump the deps",
        ],
        program: [
            "open\tbug\tt1\tFix the login",
            "open\tchore\tt2\tBump the deps",
            "closed\tbug\tt3\tFix the logout",
        ],
    });
});

/** Refer to an object without an address. */
function referencedOf(type: ObjectType, row: JsonObject): Referenced {
    return { type, row, address: undefined };
}

test("write a period as its time", () => {
    // draw a visit with a timed period
    const visit = defineObject({
        name: "visit",
        plural: "visits",
        title: t`${plural(argument("count"), { one: "visit", other: "visits" })}`,
        scope: space,
        fields: {
            title: field.string(),
            when: field.variant({
                days: {
                    title: t`All day`,
                    members: { startsOn: field.date(), endsOn: field.date() },
                },
            }),
        },
        traits: [
            timed({ in: "when", kinds: { days: { start: "startsOn", end: "endsOn" } } }),
            presentable({ title: "title" }),
        ],
    });
    const when = { kind: "days", startsOn: "2026-12-23", endsOn: "2026-12-23" };
    const frame = new Frame(
        TestCli.terminal(TerminalSize.VT100),
        CONTEXT,
        new Map(),
        RELATIONS,
        {},
    );
    const cells = frame.cells(visit, { id: "visit-1", title: "Ada", when }, ["when"]);

    expect(cells.map(({ text }) => text)).toEqual(["Wed, Dec 23"]);
});

test("draw a list by the days its dates fall on", () => {
    // group chores by their due date
    const chore = defineObject({
        name: "chore",
        plural: "chores",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: space,
        fields: { title: field.string(), dueOn: field.date().optional() },
        traits: [presentable({ title: "title" })],
    });
    const chores = [
        { id: "chore-1", title: "Sweep", dueOn: "2026-11-19" },
        { id: "chore-2", title: "Water", dueOn: "2026-11-20" },
        { id: "chore-3", title: "Paint", dueOn: "2026-12-24" },
        { id: "chore-4", title: "Tidy", dueOn: null },
    ];
    const layout = Layout.of({
        name: "due",
        title: t`Due`,
        display: { kind: "list" },
        groupBy: [{ field: "dueOn", by: "relative" }],
        orderBy: { dueOn: "asc" },
    });

    expect(
        new Frame(TestCli.terminal(TerminalSize.VT100), CONTEXT, new Map(), RELATIONS, {})
            .draw(chores, layout, chore)
            .split("\n"),
    ).toEqual([
        "     Today 1",
        "     Sweep   today",
        "",
        "     Tomorrow 1",
        "     Water   tomorrow",
        "",
        "     December 1",
        "     Paint   December 24",
        "",
        "     No value 1",
        "     Tidy",
        "",
        "     4 chores",
    ]);
});
