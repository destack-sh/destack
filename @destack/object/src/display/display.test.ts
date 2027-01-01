import { timed } from "../trait/timed.ts";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { type JsonObject, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { principal, through } from "@destack/access";
import type { OpenCondition } from "@destack/db";
import { Scope } from "@destack/sync";
import { Choice, defineObject, field, me } from "../index.ts";
import { nested, orderable } from "../trait/index.ts";
import { space } from "../test/space.ts";
import { ObjectDisplay } from "./display.ts";
import { type Period, Layout, ObjectGroup } from "../presentation/layout.ts";
import { ObjectCalendarDisplay } from "./calendar.ts";
import { ObjectNesting } from "./nesting.ts";
import { ObjectError } from "../error/error.ts";

/** The source locale, which renders a message title as written. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });

/** Where layouts run: a space at a fixed moment. */
const CONTEXT = {
    subject: undefined,
    scope: "space-1",
    installation: undefined,
    moment: { now: Date.UTC(2026, 10, 19, 12), timeZone: "Europe/Zurich" },
};

/** The person a layout runs for. */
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
        state: field.state({
            initial: "todo",
            final: ["done"],
            states: {
                todo: { title: t`Todo` },
                started: { title: t`Started` },
                done: { title: t`Done` },
            },
            transitions: {
                start: { from: ["todo"], to: "started", permission: "write" },
                finish: { from: ["started"], to: "done", permission: "write" },
            },
        }),
        assignee: field.subject().optional(),
        dueAt: field.time().optional(),
        dueOn: field.date().optional(),
        startsAt: field.time(),
        minutes: field.duration("millisecond"),
    },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [
        nested({ in: "self", optional: true, add: "write" }),
        timed({ start: "startsAt", duration: "minutes" }),
    ],
});

/** Shifts of a space, each from a start to an end. */
const shift = defineObject({
    name: "shift",
    plural: "shifts",
    title: t`${plural(argument("count"), { one: "shift", other: "shifts" })}`,
    scope: space,
    fields: { title: field.string(), startsAt: field.time(), endsAt: field.time().optional() },
    access: { permissions: { read: through("scope", "read"), write: through("scope", "read") } },
    traits: [timed({ start: "startsAt", end: "endsAt" })],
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

test("offer displays", () => {
    expect(task.displays).toEqual([
        { kind: "table" },
        { kind: "list" },
        { kind: "board" },
        { kind: "calendar", by: "dueAt" },
        { kind: "calendar", by: "dueOn" },
        { kind: "calendar", by: "startsAt" },
        { kind: "timeline" },
        { kind: "chart", form: "bar" },
    ]);
});

test("offer a feed of events", () => {
    expect({ displays: line.displays, layouts: line.layouts, layout: line.layout }).toEqual({
        displays: [
            { kind: "table" },
            { kind: "list" },
            { kind: "feed" },
            { kind: "chart", form: "bar" },
        ],
        layouts: [
            {
                name: "table",
                title: t.context("option")`Table`,
                children: "tree",
                display: { kind: "table" },
            },
            {
                name: "list",
                title: t.context("option")`List`,
                children: "tree",
                display: { kind: "list" },
            },
            {
                name: "feed",
                title: t.context("option")`Feed`,
                children: "tree",
                display: { kind: "feed" },
            },
        ],
        layout: {
            name: "feed",
            title: t.context("option")`Feed`,
            children: "tree",
            display: { kind: "feed" },
        },
    });
});

test("read layout groups", () => {
    expect(task.groupValues(grouped("state"), "state")).toEqual(["todo", "started", "done"]);
    expect(() => task.groupValues(grouped("title"), "title")).toThrow(
        ObjectError.of(
            "DECLARATION_BROKEN",
            "layout 'board' groups by 'title', which is not an enum, state, integer with choices, subject, reference to ordered objects, or a string off a board",
        ),
    );
});

test("extend list queries", () => {
    const query = { where: { title: { contains: "ship" } } };
    const window = { start: 100, end: 200 };
    const board = Layout.of({
        name: "board",
        title: t`Board`,
        display: { kind: "board" as const },
        groupBy: ["state"],
    });
    const list = { name: "list", title: t`List`, display: { kind: "list" as const } };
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
        calendar: ObjectDisplay.query(
            { kind: "calendar", by: "dueAt" },
            query,
            task,
            "UTC",
            window,
        ),
        dates: ObjectDisplay.query({ kind: "calendar", by: "dueOn" }, query, task, "UTC", {
            start: Date.UTC(2026, 11, 1),
            end: Date.UTC(2027, 0, 1),
        }),
        timeline: ObjectDisplay.query({ kind: "timeline" }, query, task, "UTC", window),
        table: ObjectDisplay.query({ kind: "table" }, query, task, "UTC"),
        feed: ObjectDisplay.query({ kind: "feed" }, query, line, "UTC"),
    }).toEqual({
        board: { where: { AND: [query.where, top] }, orderBy: { state: "asc" } },
        list: { where: { AND: [query.where, top] } },
        nested: query,
        // list a parent's children whatever the layout nests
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

test("order a layout by its groups, then by its own order, else by place", () => {
    const board = Layout.of({
        name: "board",
        title: t`Board`,
        display: { kind: "board" as const },
        groupBy: ["state"],
    });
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
    const placed = ObjectNesting.nest({ id: "id", parent: "parent" }, rows);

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
    const layout = Layout.of({
        name: "board",
        title: t`Board`,
        display: { kind: "board" as const },
        groupBy: ["state"],
        hasEmptyGroups: true,
    });
    const groups = task.groups(layout, tasks, [task.groupValues(layout, "state") ?? []]);

    // place them on days
    const moment = { now: 0, timeZone: "UTC" };
    const days = ObjectCalendarDisplay.days({ kind: "calendar", by: "dueAt" }, tasks, task, moment);
    expect({
        groups: groups.map((group) => [group.value, group.rows.map((row) => row["title"])]),
        days: days.map((day) => [day.date, day.rows.map((row) => row["title"])]),
    }).toEqual({
        groups: [
            ["todo", ["b"]],
            ["started", []],
            ["done", ["a"]],
            [null, ["c"]],
        ],
        days: [
            ["1970-01-01", ["a"]],
            ["1970-01-02", ["b"]],
            ["1970-01-03", []],
            ["1970-01-04", ["c"]],
        ],
    });
});

test("group texts by their first letter in the order people read them", () => {
    // group titles in several scripts
    const titles = [
        "24 hours",
        "Zoe",
        "anna",
        "\u00c9mile",
        "\u00dfeta",
        "\u0416anna",
        "",
        "\u674e",
    ];
    const layout = Layout.of({
        name: "list",
        title: t`List`,
        display: { kind: "list" as const },
        groupBy: ["title"],
    });
    const groups = task.groups(
        layout,
        titles.map((title) => ({ title })),
        [undefined],
    );

    // expect letters in order and the sign last
    expect(groups.map((group) => [group.value, group.rows.map((row) => row["title"])])).toEqual([
        ["A", ["anna"]],
        ["E", ["\u00c9mile"]],
        ["S", ["\u00dfeta"]],
        ["Z", ["Zoe"]],
        ["\u0416", ["\u0416anna"]],
        ["\u674e", ["\u674e"]],
        ["#", ["24 hours", ""]],
    ]);
});

test("place periods on every day they fall on", () => {
    // place a trip begun before the window, a night, a day, a midnight end and an open end
    const display = { kind: "calendar", by: "startsAt" } as const;
    const day = 86_400_000;
    const window = { start: 10 * day, end: 13 * day };
    const moment = { now: 11 * day, timeZone: "UTC" };
    const rows = [
        { title: "trip", startsAt: 8 * day, endsAt: 11 * day + 1 },
        { title: "night", startsAt: 11 * day - 1, endsAt: 11 * day + 1 },
        { title: "midnight", startsAt: 9 * day, endsAt: 10 * day },
        { title: "open", startsAt: 10 * day, endsAt: null },
        { title: "moment", startsAt: 12 * day, endsAt: 12 * day },
    ];
    const days = ObjectCalendarDisplay.days(display, rows, shift, moment, window);

    expect({
        days: days.map(({ date, rows: placed }) => [date, placed.map((row) => row["title"])]),
        query: ObjectCalendarDisplay.query(display, {}, shift, "UTC", window),
    }).toEqual({
        days: [
            ["1970-01-11", ["trip", "night", "open"]],
            ["1970-01-12", ["trip", "night"]],
            ["1970-01-13", ["moment"]],
        ],
        // read periods begun before the window that end within or after it
        query: {
            where: {
                AND: [
                    { startsAt: { lt: 13 * day } },
                    {
                        OR: [
                            { startsAt: { gte: 10 * day } },
                            { endsAt: { gt: 10 * day } },
                            { endsAt: { isNull: true } },
                        ],
                    },
                ],
            },
        },
    });
});

/** Build a board layout grouping by a field. */
function grouped(by: string): Layout {
    return Layout.of({
        name: "board",
        title: t`Board`,
        display: { kind: "board" },
        groupBy: [by],
    });
}

/** Build a list layout keeping the objects a condition takes. */
function filtered(where: OpenCondition): Layout {
    return Layout.of({ name: "open", title: t`Open`, display: { kind: "list" }, where });
}

test("group words by their initial", () => {
    // group titles by their first letter, accents folded and signs apart, inside each state
    const tasks = [
        { id: "task-1", scope: "space-1", title: "apply", state: "todo" },
        { id: "task-2", scope: "space-1", title: "Écrire", state: "todo" },
        { id: "task-3", scope: "space-1", title: "email", state: "todo" },
        { id: "task-4", scope: "space-1", title: "42 checks", state: "todo" },
    ];
    const layout = Layout.of({
        name: "index",
        title: t`Index`,
        display: { kind: "list" as const },
        groupBy: ["state", "title"],
    });
    const [todo] = task.groups(layout, tasks, [task.groupValues(layout, "state") ?? []]);
    const initials = (todo?.groups ?? []).map((group) => [
        Choice.group(task, layout, group, CONTEXT, SOURCE).title,
        group.rows.map((row) => row.title),
    ]);

    // set the state of a new task in a group, but no title
    const [first] = todo?.groups ?? [];
    const defaults = first === undefined ? undefined : task.defaults(layout, CONTEXT, first);

    expect({ initials, defaults }).toEqual({
        initials: [
            ["A", ["apply"]],
            ["E", ["Écrire", "email"]],
            ["#", ["42 checks"]],
        ],
        defaults: { state: "todo" },
    });
});

test("group and start objects by a nested key", () => {
    // group tasks by a value two keys deep
    const name = "properties.place.city";
    const layout = Layout.of({
        name: "city",
        title: t`By city`,
        display: { kind: "list" as const },
        groupBy: [name],
    });
    const tasks = [
        { id: "task-1", scope: "space-1", properties: { place: { city: "bern" } } },
        { id: "task-2", scope: "space-1", properties: { place: { city: "zug" } } },
        { id: "task-3", scope: "space-1", properties: { place: { city: "bern" } } },
    ];
    const properties = { [name]: field.enum(["bern", "zug"]) };
    const groups = task.groups(layout, tasks, [], properties);

    // start a task of each group with the value at the same keys
    expect(
        groups.map((group) => [
            group.rows.map(({ id }) => id),
            task.defaults(layout, CONTEXT, group, properties),
        ]),
    ).toEqual([
        [["task-1", "task-3"], { properties: { place: { city: "bern" } } }],
        [["task-2"], { properties: { place: { city: "zug" } } }],
    ]);
});

test("start an object with the values its layout keeps", () => {
    // take a choice's first value, a set value, and nothing for a range
    expect([
        task.defaults(filtered({ state: { in: ["started", "todo"] } }), CONTEXT),
        task.defaults(filtered({ state: "done" }), CONTEXT),
        task.defaults(filtered({ title: { contains: "a" } }), CONTEXT),
    ]).toEqual([{ state: "started" }, { state: "done" }, {}]);
});

test("start an object with the person its layout keeps", () => {
    // take the person a filter compares by id, and nothing for anyone assigned
    const context = { ...CONTEXT, subject: PERSON };
    expect([
        task.defaults(filtered({ assignee: { id: me.id } }), context),
        task.defaults(filtered({ assignee: { isNotNull: true } }), context),
    ]).toEqual([{ assignee: PERSON }, {}]);
});

/** Build a list grouped by a period. */
function periodic(name: string, by: Period): Layout {
    return Layout.of({
        name: "times",
        title: t`Times`,
        display: { kind: "list" },
        groupBy: [{ field: name, by }],
        orderBy: { [name]: "asc" },
    });
}

/** Build a group of a field's value. */
function groupAt(name: string, value: string | null): ObjectGroup {
    return new ObjectGroup({ field: name, value, rows: [], object: undefined, outer: undefined });
}

/** Title the groups of a period of the due date. */
function titlesOf(by: Period, values: readonly (string | null)[]): string[] {
    const layout = periodic("dueOn", by);

    return values.map(
        (value) => Choice.group(task, layout, groupAt("dueOn", value), CONTEXT, SOURCE).title,
    );
}

test("title groups of times in words", () => {
    // title each group of a period
    expect({
        relative: titlesOf("relative", [
            "earlier-this-month",
            "last-7-days",
            "yesterday",
            "today",
            "tomorrow",
            "next-7-days",
            "later-this-month",
            "2026-08-01",
            null,
        ]),
        day: titlesOf("day", ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"]),
        week: titlesOf("week", ["2026-11-16"]),
        month: titlesOf("month", ["2026-11-01"]),
        year: titlesOf("year", ["2026-01-01"]),
    }).toEqual({
        relative: [
            "Earlier this month",
            "Last 7 days",
            "Yesterday",
            "Today",
            "Tomorrow",
            "Next 7 days",
            "Later this month",
            "August",
            "No value",
        ],
        day: ["Yesterday", "Today", "Tomorrow", "Saturday, November 21"],
        week: ["November 16 – 22"],
        month: ["November"],
        year: ["2026"],
    });
});

/** Read the values a group of times gives. */
function placedIn(name: string, by: Period, value: string | null): [JsonObject, boolean] {
    const layout = periodic(name, by);
    const group = groupAt(name, value);

    return [task.defaults(layout, CONTEXT, group), task.isAssignable(layout, group, CONTEXT)];
}

test("place an object in a group of one day of a date alone", () => {
    expect({
        day: placedIn("dueOn", "day", "2026-12-24"),
        yesterday: placedIn("dueOn", "relative", "yesterday"),
        tomorrow: placedIn("dueOn", "relative", "tomorrow"),
        week: placedIn("dueOn", "relative", "next-7-days"),
        month: placedIn("dueOn", "month", "2026-12-01"),
        none: placedIn("dueOn", "relative", null),
        time: placedIn("dueAt", "relative", "today"),
    }).toEqual({
        day: [{ dueOn: "2026-12-24" }, true],
        yesterday: [{ dueOn: "2026-11-18" }, true],
        tomorrow: [{ dueOn: "2026-11-20" }, true],
        week: [{}, false],
        month: [{}, false],
        none: [{}, false],
        time: [{}, false],
    });
});

test("group by the time of a record", () => {
    const grouping = task.grouping(periodic("createdAt", "day"), "createdAt");
    expect([grouping.field.type, grouping.name, grouping.by]).toEqual(["time", "createdAt", "day"]);
});

test("refuse a period of a field without a time", async () => {
    expect(await refusal(() => task.grouping(periodic("state", "week"), "state"))).toEqual([
        "INTERNAL_SERVER_ERROR",
        "DECLARATION_BROKEN",
        "layout 'times' groups 'state' by 'week', which is not a time or a date",
    ]);
});
