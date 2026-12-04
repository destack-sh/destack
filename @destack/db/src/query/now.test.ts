import { expect, test } from "@destack/test";
import { Condition } from "./condition.ts";
import { Now, now } from "./now.ts";

/** Noon of 2026-11-19 in UTC, a Thursday. */
const NOON = Date.UTC(2026, 10, 19, 12);

/** Noon of 2026-03-29 in UTC, the day Vienna moves its clocks forward. */
const SPRING = Date.UTC(2026, 2, 29, 12);

/** The moment in Vienna. */
const VIENNA = { now: NOON, timeZone: "Europe/Vienna" };

test("round now by zone", () => {
    expect({
        exact: now.at(VIENNA),
        weekAgo: now.minus({ days: 7 }).at(VIENNA),
        micro: now.microseconds().at({ now: 2, timeZone: "UTC" }),
        day: now.start("day").at(VIENNA),
        tomorrow: now.start("day").plus({ days: 1 }).at(VIENNA),
        week: now.start("week").at(VIENNA),
        month: now.start("month").at(VIENNA),
        spring: now.start("day").at({ now: SPRING, timeZone: "Europe/Vienna" }),
        short: now
            .start("day")
            .plus({ days: 1, hours: 1 })
            .at({ now: SPRING, timeZone: "Europe/Vienna" }),
        before: now.start("week").minus({ days: 1 }).at({ now: SPRING, timeZone: "Europe/Vienna" }),
        utc: now.start("day").at({ now: NOON, timeZone: "UTC" }),
    }).toEqual({
        exact: NOON,
        weekAgo: NOON - 7 * 86_400_000,
        micro: 2000,
        day: Date.UTC(2026, 10, 18, 23),
        tomorrow: Date.UTC(2026, 10, 19, 23),
        week: Date.UTC(2026, 10, 15, 23),
        month: Date.UTC(2026, 9, 31, 23),
        spring: Date.UTC(2026, 2, 28, 23),
        short: Date.UTC(2026, 2, 29, 23),
        before: Date.UTC(2026, 2, 21, 23),
        utc: Date.UTC(2026, 10, 19),
    });
});

test("read times by placeholder", () => {
    const time = now.start("week").minus({ days: 1 }).microseconds();

    expect({
        parsed: Now.parse(time.placeholder),
        other: Now.parse("owner"),
    }).toEqual({ parsed: time, other: undefined });
});

test("bind times to a moment and placeholders to values", () => {
    const condition = {
        dueAt: { lt: now.start("day") },
        OR: [{ seenAt: { gte: { placeholder: now.minus({ hours: 1 }).placeholder } } }],
        owner: { placeholder: "owner" },
        name: { placeholder: "query" },
    };

    // bind the owner, leaving the placeholder without a value
    expect(Condition.at(condition, VIENNA, { owner: "user-1" })).toEqual({
        dueAt: { lt: Date.UTC(2026, 10, 18, 23) },
        OR: [{ seenAt: { gte: NOON - 3_600_000 } }],
        owner: "user-1",
        name: { placeholder: "query" },
    });
});

test("write placeholders as JSON", () => {
    const condition = { dueAt: { lt: now.start("day") }, owner: { placeholder: "owner" } };
    const written = Condition.json(condition);

    expect({ written, bound: Condition.at(written, VIENNA, {}) }).toEqual({
        written: { dueAt: { lt: { placeholder: "now1_0_day" } }, owner: { placeholder: "owner" } },
        bound: Condition.at(condition, VIENNA, {}),
    });
});

test("round dates by zone", () => {
    // half past eleven in UTC is already the next day in Vienna
    const late = { now: Date.UTC(2026, 10, 19, 23, 30), timeZone: "Europe/Vienna" };
    const today = now.date();

    expect({
        today: today.at(late),
        utc: today.at({ now: late.now, timeZone: "UTC" }),
        yesterday: today.start("day").minus({ days: 1 }).at(late),
        week: today.start("week").at(late),
        nextWeek: today.start("week").plus({ days: 7 }).at(late),
        month: today.start("month").at(late),
    }).toEqual({
        today: "2026-11-20",
        utc: "2026-11-19",
        yesterday: "2026-11-19",
        week: "2026-11-16",
        nextWeek: "2026-11-23",
        month: "2026-11-01",
    });
});

test("read and bind dates by placeholder", () => {
    const next = now.start("week").plus({ days: 7 }).date();
    const condition = Condition.json({ dueOn: { gte: now.start("week").date(), lt: next } });

    expect({
        parsed: Now.parse(next.placeholder),
        written: condition,
        bound: Condition.at(condition, VIENNA, {}),
    }).toEqual({
        parsed: next,
        written: {
            dueOn: {
                gte: { placeholder: "nowdate_0_week" },
                lt: { placeholder: "nowdate_604800000_week" },
            },
        },
        bound: { dueOn: { gte: "2026-11-16", lt: "2026-11-23" } },
    });
});

test("find when values come due", () => {
    // read the UTC time from which now reaches or passes a field's value, none for another kind
    const today = now.date();

    expect({
        reached: today.due("2026-11-20", true),
        passed: today.due("2026-11-20", false),
        weekAhead: today.plus({ days: 7 }).due("2026-11-20", true),
        nextMonday: today.start("week").due("2026-11-18", true),
        monday: today.start("week").due("2026-11-16", true),
        nextMonth: today.start("month").due("2026-11-02", true),
        roundedTime: now.start("day").due(NOON, true),
        absent: [today.due(null, true), today.due(NOON, true), now.due("2026-11-20", true)],
        last: [today.last, now.last],
    }).toEqual({
        reached: Date.UTC(2026, 10, 20),
        passed: Date.UTC(2026, 10, 21),
        weekAhead: Date.UTC(2026, 10, 13),
        nextMonday: Date.UTC(2026, 10, 23),
        monday: Date.UTC(2026, 10, 16),
        nextMonth: Date.UTC(2026, 11, 1),
        roundedTime: Date.UTC(2026, 10, 20),
        absent: [undefined, undefined, undefined],
        last: ["9999-12-31", Number.MAX_SAFE_INTEGER],
    });
});
