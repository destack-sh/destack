import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { through } from "@destack/access";
import { defineObject, field } from "../index.ts";
import { nested } from "../trait/index.ts";
import { space } from "../test/space.ts";
import { ObjectLayout } from "./layout.ts";
import { ObjectView } from "../presentation/view.ts";
import { ObjectCalendarLayout } from "./calendar.ts";
import { ObjectTimelineLayout } from "./timeline.ts";
import { ObjectTreeLayout } from "./tree.ts";
import { ObjectError } from "../error/error.ts";

/** Tasks nested under each other, with a state, two times and a declared timeline. */
const task = defineObject({
    name: "task",
    plural: "tasks",
    title: t`${plural(argument("count"), { one: "Task", other: "Tasks" })}`,
    scope: space,
    fields: {
        title: field.string(),
        state: field.enum(["todo", "started", "done"]),
        dueAt: field.time().optional(),
        dueOn: field.date().optional(),
        startsAt: field.time(),
        minutes: field.integer(),
    },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [nested({ in: "self", optional: true, add: "write" })],
    presentable: {
        views: [
            {
                name: "schedule",
                title: t`Schedule`,
                layout: {
                    kind: "timeline",
                    start: "startsAt",
                    end: { duration: "minutes" },
                    unit: "millisecond",
                },
            },
        ],
    },
});

/** Log lines of a space, each with a level and a message. */
const line = defineObject({
    name: "line",
    plural: "lines",
    title: t`${plural(argument("count"), { one: "Line", other: "Lines" })}`,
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
        { kind: "timeline", start: "startsAt", end: { duration: "minutes" }, unit: "millisecond" },
    ]);
});

test("offer a feed of events", () => {
    expect({ layouts: line.layouts, views: line.views }).toEqual({
        layouts: [{ kind: "table" }, { kind: "list" }, { kind: "board" }, { kind: "feed" }],
        views: [{ name: "feed", title: t.context("option")`Feed`, layout: { kind: "feed" } }],
    });
});

test("read view groups", () => {
    expect(task.groupValues(grouped("state"), "state")).toEqual(["todo", "started", "done"]);
    expect(() => task.groupValues(grouped("title"), "title")).toThrow(
        ObjectError.of(
            "DECLARATION_BROKEN",
            "view 'board' groups by 'title', which is not an enum, state, integer with choices, subject or reference to ordered objects",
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

    expect({
        board: task.viewed(board, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        list: task.viewed(list, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        nested: task.viewed({ ...list, hasNested: true }, query, {
            subject: undefined,
            scope: "space-1",
            installation: undefined,
            moment: { now: 0, timeZone: "UTC" },
        }),
        calendar: ObjectLayout.query(
            { kind: "calendar", by: "dueAt" },
            query,
            task.fields,
            "UTC",
            window,
        ),
        dates: ObjectLayout.query({ kind: "calendar", by: "dueOn" }, query, task.fields, "UTC", {
            start: Date.UTC(2026, 11, 1),
            end: Date.UTC(2027, 0, 1),
        }),
        timeline: ObjectLayout.query(
            {
                kind: "timeline",
                start: "startsAt",
                end: { duration: "minutes" },
                unit: "millisecond",
            },
            query,
            task.fields,
            "UTC",
            window,
        ),
        table: ObjectLayout.query({ kind: "table" }, query, task.fields, "UTC"),
        feed: ObjectLayout.query({ kind: "feed" }, query, line.fields, "UTC"),
    }).toEqual({
        board: { where: { AND: [query.where, top] }, orderBy: { state: "asc" } },
        list: { where: { AND: [query.where, top] } },
        nested: query,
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

test("nest rows and read periods", () => {
    // nest a child under its root by key and one by reference, an orphan as a second root
    const rows = [
        { id: "b", parent: "a" },
        { id: "a", parent: null },
        { id: "c", parent: "missing" },
        { id: "d", parent: task.reference("space-1", "a") },
    ];
    const placed = ObjectTreeLayout.nest({ kind: "tree", id: "id", parent: "parent" }, rows);

    // read periods by an end field, by a duration in microseconds, and none for an open row
    const byEnd = {
        kind: "timeline",
        start: "start",
        end: { field: "end" },
        unit: "millisecond",
    } as const;
    const byDuration = {
        kind: "timeline",
        start: "start",
        end: { duration: "length" },
        unit: "microsecond",
    } as const;
    expect({
        nested: placed.map((each) => [each.row["id"], each.isLast]),
        byEnd: ObjectTimelineLayout.period(byEnd, { start: 10, end: 25 }),
        byDuration: ObjectTimelineLayout.period(byDuration, { start: 10_000, length: 5000 }),
        open: ObjectTimelineLayout.period(byEnd, { start: 10, end: null }),
    }).toEqual({
        nested: [
            ["a", []],
            ["b", [false]],
            ["d", [true]],
            ["c", []],
        ],
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, end: 15 },
        open: undefined,
    });
});

test("lay out boards calendars timelines", () => {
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

    // place them on days, and on an axis from the first start to the last end
    const days = ObjectCalendarLayout.days({ kind: "calendar", by: "dueAt" }, tasks, "UTC");
    const timeline = {
        kind: "timeline",
        start: "start",
        end: { field: "end" },
        unit: "millisecond",
    } as const;
    const axis = ObjectTimelineLayout.axis(timeline, [
        { id: "x", start: 100, end: 150 },
        { id: "y", start: 150, end: 300 },
        { id: "z", start: 120, end: null },
    ]);
    expect({
        groups: groups.map((group) => [group.value, group.rows.map((row) => row["title"])]),
        days: days.map((day) => [day.date, day.rows.map((row) => row["title"])]),
        axis: {
            window: axis?.window,
            entries: axis?.entries.map((each) => [each.row["id"], each.start, each.end]),
        },
        open: ObjectTimelineLayout.axis(timeline, [{ id: "z", start: 120, end: null }]),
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
        axis: {
            window: { start: 100, end: 300 },
            entries: [
                ["x", 100, 150],
                ["y", 150, 300],
            ],
        },
        open: undefined,
    });
});

test("mark failures and critical path", () => {
    // a request whose read runs first and whose write, then its commit, sets the end
    const timeline = {
        kind: "timeline",
        start: "start",
        end: { field: "end" },
        unit: "millisecond",
        failed: { field: "status", value: "error" },
    } as const;
    const tree = { kind: "tree", id: "id", parent: "parent" } as const;
    const rows = [
        { id: "request", parent: null, start: 0, end: 100, status: "ok" },
        { id: "read", parent: "request", start: 5, end: 30, status: "ok" },
        { id: "cache", parent: "request", start: 10, end: 20, status: "error" },
        { id: "write", parent: "request", start: 40, end: 95, status: "ok" },
        { id: "commit", parent: "write", start: 80, end: 94, status: "ok" },
        { id: "log", parent: "write", start: 45, end: 50, status: "ok" },
    ];
    const critical = ObjectTimelineLayout.critical(timeline, tree, rows);

    expect({
        failed: rows
            .filter((row) => ObjectTimelineLayout.isFailed(timeline, row))
            .map((row) => row.id),
        critical: rows.filter((row) => critical.has(row)).map((row) => row.id),
    }).toEqual({
        failed: ["cache"],
        critical: ["request", "read", "write", "commit", "log"],
    });
});

/** Build a board view grouping by a field. */
function grouped(by: string): ObjectView {
    return { name: "board", title: t`Board`, layout: { kind: "board" }, groupBy: [by] };
}
