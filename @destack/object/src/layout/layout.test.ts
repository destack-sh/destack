import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { principal, through } from "@destack/access";
import type { OpenCondition } from "@destack/db";
import { Scope } from "@destack/sync";
import { Choice, defineObject, field, me } from "../index.ts";
import { nested, orderable } from "../trait/index.ts";
import { space } from "../test/space.ts";
import { ObjectLayout } from "./layout.ts";
import { ObjectView } from "../presentation/view.ts";
import { ObjectCalendarLayout } from "./calendar.ts";
import { ObjectTreeLayout } from "./tree.ts";
import { ObjectError } from "../error/error.ts";

/** The source locale, which renders a message title as written. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Where views run: a space at a fixed moment. */
const CONTEXT = {
    subject: undefined,
    scope: "space-1",
    installation: undefined,
    moment: { now: Date.UTC(2026, 10, 19, 12), timeZone: "Europe/Zurich" },
};

/** The person a view runs for. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-019f7480-0000-7000-8000-000000000002",
);

/** Tasks nested under each other, with a state, times and a length. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "task", other: "tasks" })}`,
    scope: space,
    fields: {
        title: field.string(),
        state: field.enum(["todo", "started", "done"]),
        assignee: field.subject().optional(),
        dueAt: field.time().optional(),
        dueOn: field.date().optional(),
        startsAt: field.time(),
        minutes: field.duration("millisecond"),
    },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [nested({ in: "self", optional: true, add: "write" })],
    timed: { start: "startsAt", duration: "minutes" },
});

/** Cards placed by hand within their state. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: space,
    fields: { title: field.string(), state: field.enum(["todo", "started", "done"]) },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [orderable()],
});

/** Log lines of a space, each with a level and a message. */
const line = defineObject({
    name: "line",
    plural: "lines",
    title: t`${plural(argument("count"), { one: "line", other: "lines" })}`,
    scope: space,
    storage: {
        kind: "events",
        flush: { maxAge: { hours: 1 }, maxRows: 1000 },
        retention: { days: 30 },
        delivery: "at-most-once",
    },
    fields: {
        level: field.enum(["info", "error"]),
        message: field.string(),
        data: field.json(schema.object({})),
    },
    access: { permissions: { read: through("scope", "read") } },
});

test("offer layouts", () => {
    expect(task.layouts).toEqual([
        { kind: "table" },
        { kind: "list" },
        { kind: "tree", id: "id", parent: "parent" },
        { kind: "board" },
        { kind: "calendar", by: "dueAt" },
        { kind: "calendar", by: "dueOn" },
        { kind: "calendar", by: "startsAt" },
        { kind: "timeline" },
    ]);
});

test("offer a feed of events", () => {
    expect({ layouts: line.layouts, views: line.views, view: line.view }).toEqual({
        layouts: [{ kind: "table" }, { kind: "list" }, { kind: "board" }, { kind: "feed" }],
        views: [
            {
                name: "table",
                title: t.context("option")`Table`,
                children: "tree",
                layout: { kind: "table" },
            },
            {
                name: "list",
                title: t.context("option")`List`,
                children: "tree",
                layout: { kind: "list" },
            },
            {
                name: "board",
                title: t.context("option")`Board`,
                children: "tree",
                layout: { kind: "board" },
            },
            {
                name: "feed",
                title: t.context("option")`Feed`,
                children: "tree",
                layout: { kind: "feed" },
            },
        ],
        view: {
            name: "feed",
            title: t.context("option")`Feed`,
            children: "tree",
            layout: { kind: "feed" },
        },
    });
});

test("read view groups", () => {
    expect(task.groupValues(grouped("state"), "state")).toEqual(["todo", "started", "done"]);
    expect(() => task.groupValues(grouped("title"), "title")).toThrow(
        ObjectError.of(
            "DECLARATION_BROKEN",
            "view 'board' groups by 'title', which is not an enum, state, integer with choices, subject, reference to ordered objects, or a string off a board",
        ),
    );
});

test("extend list queries", () => {
    const query = { where: { title: { contains: "ship" } } };
    const window = { start: 100, end: 200 };
    const board = {
        name: "board",
        title: t`Board`,
        layout: { kind: "board" as const },
        groupBy: ["state"],
    };
    const list = { name: "list", title: t`List`, layout: { kind: "list" as const } };
    const top = { parent: { id: { isNull: true } } };
    const children = { where: { parent: { id: "task-1" } } };

    expect({
        board: task.narrow(board, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        list: task.narrow(list, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        nested: task.narrow({ ...list, children: "tree" }, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        children: task.narrow(list, children, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        calendar: ObjectLayout.query({ kind: "calendar", by: "dueAt" }, query, task, "UTC", window),
        dates: ObjectLayout.query({ kind: "calendar", by: "dueOn" }, query, task, "UTC", {
            start: Date.UTC(2026, 11, 1),
            end: Date.UTC(2027, 0, 1),
        }),
        timeline: ObjectLayout.query({ kind: "timeline" }, query, task, "UTC", window),
        table: ObjectLayout.query({ kind: "table" }, query, task, "UTC"),
        feed: ObjectLayout.query({ kind: "feed" }, query, line, "UTC"),
    }).toEqual({
        board: { where: { AND: [query.where, top] }, orderBy: { state: "asc" } },
        list: { where: { AND: [query.where, top] } },
        nested: query,
        // list a parent's children whatever the view nests
        children,
        calendar: { where: { AND: [query.where, { dueAt: { gte: 100, lt: 200 } }] } },
        dates: {
            where: { AND: [query.where, { dueOn: { gte: "2026-12-01", lt: "2027-01-01" } }] },
        },
        timeline: {
            where: { AND: [query.where, { startsAt: { lt: 200 } }] },
            orderBy: { startsAt: "asc" },
        },
        table: query,
        // read the newest events first, so a limit keeps the latest
        feed: { ...query, orderBy: { time: "desc" } },
    });
});

test("order a view by its groups, then by its own order, else by place", () => {
    const board = {
        name: "board",
        title: t`Board`,
        layout: { kind: "board" as const },
        groupBy: ["state"],
    };
    const sorted = { ...board, orderBy: { title: "asc" as const } };
    const query: { readonly orderBy?: Readonly<Record<string, "asc" | "desc">> } = {};

    expect({
        placed: card.narrow(board, query, CONTEXT).orderBy,
        sorted: card.narrow(sorted, query, CONTEXT).orderBy,
        ungrouped: card.narrow({ ...board, groupBy: [] }, query, CONTEXT).orderBy,
    }).toEqual({
        placed: { state: "asc", position: "asc", id: "asc" },
        sorted: { state: "asc", title: "asc" },
        ungrouped: { position: "asc", id: "asc" },
    });
});

test("nest rows by key and by reference", () => {
    // nest a child under its root by key and one by reference, an orphan as a second root
    const rows = [
        { id: "b", parent: "a" },
        { id: "a", parent: null },
        { id: "c", parent: "missing" },
        { id: "d", parent: task.reference("space-1", "a") },
    ];
    const placed = ObjectTreeLayout.nest({ kind: "tree", id: "id", parent: "parent" }, rows);

    expect(placed.map((each) => [each.row["id"], each.isLast])).toEqual([
        ["a", []],
        ["b", [false]],
        ["d", [true]],
        ["c", []],
    ]);
});

test("lay out boards and calendars", () => {
    // group tasks by state, an unknown state under no value
    const tasks = [
        { title: "a", state: "done", dueAt: 0 },
        { title: "b", state: "todo", dueAt: 86_400_000 + 5 },
        { title: "c", state: "lost", dueAt: 86_400_000 * 3 },
    ];
    const view = {
        name: "board",
        title: t`Board`,
        layout: { kind: "board" as const },
        groupBy: ["state"],
        hasEmptyGroups: true,
    };
    const groups = task.groups(view, tasks, [task.groupValues(view, "state") ?? []]);

    // place them on days
    const days = ObjectCalendarLayout.days({ kind: "calendar", by: "dueAt" }, tasks, "UTC");
    expect({
        groups: groups.map((group) => [group.value, group.rows.map((row) => row["title"])]),
        days: days.map((day) => [day.date, day.rows.map((row) => row["title"])]),
    }).toEqual({
        groups: [
            [null, ["c"]],
            ["todo", ["b"]],
            ["started", []],
            ["done", ["a"]],
        ],
        days: [
            ["1970-01-01", ["a"]],
            ["1970-01-02", ["b"]],
            ["1970-01-03", []],
            ["1970-01-04", ["c"]],
        ],
    });
});

/** Build a board view grouping by a field. */
function grouped(by: string): ObjectView {
    return { name: "board", title: t`Board`, layout: { kind: "board" }, groupBy: [by] };
}

/** Build a list view keeping the objects a condition takes. */
function filtered(where: OpenCondition): ObjectView {
    return ObjectView.of({ name: "open", title: t`Open`, layout: { kind: "list" }, where });
}

test("group words by their initial", () => {
    // group titles by their first letter, accents folded and signs apart, inside each state
    const tasks = [
        { id: "task-1", scope: "space-1", title: "apply", state: "todo" },
        { id: "task-2", scope: "space-1", title: "Écrire", state: "todo" },
        { id: "task-3", scope: "space-1", title: "email", state: "todo" },
        { id: "task-4", scope: "space-1", title: "42 checks", state: "todo" },
    ];
    const view = {
        name: "index",
        title: t`Index`,
        layout: { kind: "list" as const },
        groupBy: ["state", "title"],
    };
    const [todo] = task.groups(view, tasks, [task.groupValues(view, "state") ?? []]);
    const initials = (todo?.groups ?? []).map((group) => [
        Choice.group(task, view, group, CONTEXT, SOURCE).title,
        group.rows.map((row) => row.title),
    ]);

    // set the state of a new task in a group, but no title
    const [first] = todo?.groups ?? [];
    const defaults = first === undefined ? undefined : task.defaults(view, CONTEXT, first);

    expect({ initials, defaults }).toEqual({
        initials: [
            ["A", ["apply"]],
            ["E", ["Écrire", "email"]],
            ["#", ["42 checks"]],
        ],
        defaults: { state: "todo" },
    });
});

test("start an object with the values its view keeps", () => {
    // take a choice's first value, a set value, and nothing for a range
    expect([
        task.defaults(filtered({ state: { in: ["started", "todo"] } }), CONTEXT),
        task.defaults(filtered({ state: "done" }), CONTEXT),
        task.defaults(filtered({ title: { contains: "a" } }), CONTEXT),
    ]).toEqual([{ state: "started" }, { state: "done" }, {}]);
});

test("start an object with the person its view keeps", () => {
    // take the person a filter compares by id, and nothing for anyone assigned
    const context = { ...CONTEXT, subject: PERSON };
    expect([
        task.defaults(filtered({ assignee: { id: me.id } }), context),
        task.defaults(filtered({ assignee: { isNotNull: true } }), context),
    ]).toEqual([{ assignee: PERSON }, {}]);
});
