import { timed } from "./timed.ts";
import { through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";

/** Requests of a space, each from a start to an end, succeeding or failing. */
const request = defineObject({
    name: "request",
    plural: "requests",
    title: t`${plural(argument("count"), { one: "request", other: "requests" })}`,
    scope: space,
    fields: {
        start: field.time(),
        end: field.time().optional(),
        status: field.enum(["ok", "error"], {
            ok: { title: t`OK`, outcome: "success" },
            error: { title: t`Error`, outcome: "failure" },
        }),
        parent: field.string().optional(),
    },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "start", end: "end" })],
});

/** Queries of a space, each from a start for a length in microseconds. */
const query = defineObject({
    name: "query",
    plural: "queries",
    title: t`${plural(argument("count"), { one: "query", other: "queries" })}`,
    scope: space,
    fields: { start: field.time(), length: field.duration("microsecond") },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "start", duration: "length" })],
});

/** Sprints of a space, each over whole days from a start day to an end day. */
const sprint = defineObject({
    name: "sprint",
    plural: "sprints",
    title: t`${plural(argument("count"), { one: "sprint", other: "sprints" })}`,
    scope: space,
    fields: { startsOn: field.date(), endsOn: field.date().optional() },
    access: { permissions: { read: through("scope", "read") } },
    traits: [timed({ start: "startsOn", end: "endsOn" })],
});

/** Read periods in UTC, at a fixed time now. */
const MOMENT = { timeZone: "UTC", now: 1000 } as const;

/** A day in milliseconds. */
const DAY = 86_400_000;

test("read periods by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");

    expect({
        byEnd: requests.period({ start: 10, end: 25 }, MOMENT),
        byDuration: queries.period({ start: 10, length: 5000 }, MOMENT),
        open: requests.period({ start: 10, end: null }, MOMENT),
    }).toEqual({
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, end: 15 },
        // run an open end to now
        open: { start: 10, end: 1000 },
    });
});

test("write periods back by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");
    const period = { start: 10, end: 25 };

    // write the fields each type's period takes, a duration in its own unit, and read them back
    expect({
        inputs: [requests.inputs, queries.inputs],
        byEnd: requests.values(period, MOMENT),
        byDuration: queries.values(period, MOMENT),
        back: queries.period(queries.values(period, MOMENT), MOMENT),
    }).toEqual({
        inputs: [
            ["start", "end"],
            ["start", "length"],
        ],
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, length: 15_000 },
        back: period,
    });
});

test("read and write periods over whole days", () => {
    // read a day's start, the end day through its last instant, and an open end to now
    const times = present(sprint.timed, "the sprint times");
    const zurich = { timeZone: "Europe/Zurich", now: Date.UTC(2026, 11, 10, 12) } as const;
    const start = Date.UTC(2026, 11, 1) - DAY / 24;

    expect({
        closed: times.period({ startsOn: "2026-12-01", endsOn: "2026-12-07" }, zurich),
        open: times.period({ startsOn: "2026-12-01", endsOn: null }, zurich),
        future: times.period({ startsOn: "2026-12-20", endsOn: null }, zurich),
        values: times.values({ start, end: start + 7 * DAY }, zurich),
        query: times.query({}, "Europe/Zurich", { start, end: start + 7 * DAY }),
    }).toEqual({
        closed: { start, end: start + 7 * DAY },
        open: { start, end: zurich.now },
        // run an open end at least through its start day
        future: { start: start + 19 * DAY, end: start + 20 * DAY },
        values: { startsOn: "2026-12-01", endsOn: "2026-12-07" },
        query: { where: { startsOn: { lte: "2026-12-07" } }, orderBy: { startsOn: "asc" } },
    });
});

test("move objects to a start, as long as before", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");
    const sprints = present(sprint.timed, "the sprint times");

    expect({
        closed: requests.move({ start: 100, end: 400 }, 1000, MOMENT),
        open: requests.move({ start: 100, end: null }, 1000, MOMENT),
        duration: queries.move({ start: 100, length: 50_000 }, 1000, MOMENT),
        days: sprints.move({ startsOn: "2026-10-01", endsOn: "2026-10-08" }, 14 * DAY, MOMENT),
        unstarted: requests.move({ start: null, end: null }, 1000, MOMENT),
    }).toEqual({
        closed: { start: 1000, end: 1300 },
        open: { start: 1000, end: null },
        duration: { start: 1000, length: 50_000 },
        days: { startsOn: "1970-01-15", endsOn: "1970-01-22" },
        unstarted: {},
    });
});

test("place timed objects on one axis", () => {
    // span the closed ones and the open one running to now
    const times = present(request.timed, "the request times");
    const axis = times.axis(
        [
            { id: "x", start: 100, end: 150 },
            { id: "y", start: 150, end: 300 },
            { id: "z", start: 120, end: null },
        ],
        MOMENT,
    );

    expect({
        window: axis?.window,
        entries: axis?.entries.map((each) => [each.row["id"], each.start, each.end]),
        empty: times.axis([], MOMENT),
    }).toEqual({
        window: { start: 100, end: 1000 },
        entries: [
            ["x", 100, 150],
            ["y", 150, 300],
            ["z", 120, 1000],
        ],
        empty: undefined,
    });
});

test("mark failures and the critical path", () => {
    // a request whose read runs first and whose write, then its commit, sets the end
    const times = present(request.timed, "the request times");
    const nesting = { id: "id", parent: "parent" };
    const rows = [
        { id: "request", parent: null, start: 0, end: 100, status: "ok" },
        { id: "read", parent: "request", start: 5, end: 30, status: "ok" },
        { id: "cache", parent: "request", start: 10, end: 20, status: "error" },
        { id: "write", parent: "request", start: 40, end: 95, status: "ok" },
        { id: "commit", parent: "write", start: 80, end: 94, status: "ok" },
        { id: "log", parent: "write", start: 45, end: 50, status: "ok" },
    ];
    const critical = times.critical(nesting, rows, MOMENT);

    expect({
        outcomes: rows.map((row) => [row.id, request.outcome(row)]),
        critical: rows.filter((row) => critical.has(row)).map((row) => row.id),
    }).toEqual({
        outcomes: [
            ["request", "success"],
            ["read", "success"],
            ["cache", "failure"],
            ["write", "success"],
            ["commit", "success"],
            ["log", "success"],
        ],
        critical: ["request", "read", "write", "commit", "log"],
    });
});

test("refuse times of a field that holds none", () => {
    expect(
        () =>
            defineObject({
                name: "note",
                plural: "notes",
                title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
                scope: space,
                fields: { title: field.string(), length: field.duration("millisecond") },
                access: { permissions: { read: through("scope", "read") } },
                traits: [timed({ start: "title", duration: "length" })],
            }).timed,
    ).toThrow(new TypeError("note is timed by 'title', which is no time or date field"));
});
