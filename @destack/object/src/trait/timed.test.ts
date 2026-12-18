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

test("read periods by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");

    expect({
        byEnd: requests.period({ start: 10, end: 25 }),
        byDuration: queries.period({ start: 10, length: 5000 }),
        open: requests.period({ start: 10, end: null }),
    }).toEqual({
        byEnd: { start: 10, end: 25 },
        byDuration: { start: 10, end: 15 },
        open: undefined,
    });
});

test("write periods back by an end and by a duration", () => {
    const requests = present(request.timed, "the request times");
    const queries = present(query.timed, "the query times");
    const period = { start: 10, end: 25 };

    // write the fields each type's period takes, a duration in its own unit, and read them back
    expect({
        inputs: [requests.inputs, queries.inputs],
        byEnd: requests.values(period),
        byDuration: queries.values(period),
        back: queries.period(queries.values(period)),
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

test("place timed objects on one axis", () => {
    // span the closed ones, and none when every one is open
    const times = present(request.timed, "the request times");
    const axis = times.axis([
        { id: "x", start: 100, end: 150 },
        { id: "y", start: 150, end: 300 },
        { id: "z", start: 120, end: null },
    ]);

    expect({
        window: axis?.window,
        entries: axis?.entries.map((each) => [each.row["id"], each.start, each.end]),
        open: times.axis([{ id: "z", start: 120, end: null }]),
    }).toEqual({
        window: { start: 100, end: 300 },
        entries: [
            ["x", 100, 150],
            ["y", 150, 300],
        ],
        open: undefined,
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
    const critical = times.critical(nesting, rows);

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
    ).toThrow(new TypeError("note is timed by 'title', which is no time field"));
});
