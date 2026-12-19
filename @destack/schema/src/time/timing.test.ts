import { expect, test } from "@destack/test";
import { Timing } from "./timing.ts";

/** Nine in the morning in Berlin. */
const MORNING: Timing = { timing: "cron", cron: "0 9 * * *", timezone: "Europe/Berlin" };

/** Mondays at nine in Berlin, from Monday the 23rd of March 2026. */
const MONDAYS: Timing = {
    timing: "calendar",
    rule: { frequency: "weekly" },
    startsOn: "2026-03-23",
    at: "09:00",
    timezone: "Europe/Berlin",
};

test("follow a cron calendar across DST", () => {
    // step from the day before the change to the morning of the change
    const after = Date.parse("2026-03-28T12:00:00Z");
    expect(Timing.following(MORNING, after)).toBe(Date.parse("2026-03-29T07:00:00Z"));

    // list the two latest mornings and mark the earlier ones as more than the limit
    const recent = Timing.recent(
        MORNING,
        Date.parse("2026-03-26T12:00:00Z"),
        Date.parse("2026-03-31T00:00:00Z"),
        2,
    );
    expect(recent).toEqual({
        due: [Date.parse("2026-03-29T07:00:00Z"), Date.parse("2026-03-30T07:00:00Z")],
        earlier: "many",
    });

    // end the calendar before an occurrence at its end
    const ended = { ...MORNING, endsAt: Date.parse("2026-03-29T07:00:00Z") };
    expect(Timing.following(ended, after)).toBeUndefined();
});

test("follow a weekly rule across DST", () => {
    // step from the first Monday, before the change, to the next, after it
    const first = Date.parse("2026-03-23T08:00:00Z");
    expect([Timing.following(MONDAYS, first - 1), Timing.following(MONDAYS, first)]).toEqual([
        first,
        Date.parse("2026-03-30T07:00:00Z"),
    ]);

    // list the Mondays of April, the earliest beyond the limit
    const recent = Timing.recent(
        MONDAYS,
        Date.parse("2026-04-01T00:00:00Z"),
        Date.parse("2026-04-30T00:00:00Z"),
        3,
    );
    expect(recent).toEqual({
        due: [
            Date.parse("2026-04-13T07:00:00Z"),
            Date.parse("2026-04-20T07:00:00Z"),
            Date.parse("2026-04-27T07:00:00Z"),
        ],
        earlier: 1,
    });
});

test("skip the weeks between a fortnightly rule's days, and end with its count", () => {
    // step from one Monday to the one two weeks later
    const fortnightly: Timing = { ...MONDAYS, rule: { frequency: "weekly", interval: 2 } };
    expect(Timing.following(fortnightly, Date.parse("2026-03-23T08:00:00Z"))).toBe(
        Date.parse("2026-04-06T07:00:00Z"),
    );

    // end after the rule's last day
    const twice: Timing = { ...MONDAYS, rule: { frequency: "weekly", count: 2 } };
    expect(Timing.following(twice, Date.parse("2026-03-30T07:00:00Z"))).toBeUndefined();
});

test("repeat every two hours within a weekday's working hours", () => {
    // fall at nine, eleven, one, three and five, then the next weekday at nine
    const working: Timing = {
        ...MONDAYS,
        rule: { frequency: "weekly", byDay: [1, 2, 3, 4, 5].map((day) => ({ day })) },
        every: 120,
        lastAt: "17:00",
    };
    const recent = Timing.recent(
        working,
        Date.parse("2026-04-03T00:00:00Z"),
        Date.parse("2026-04-06T08:00:00Z"),
        10,
    );
    expect(recent).toEqual({
        due: ["07", "09", "11", "13", "15"]
            .map((hour) => Date.parse(`2026-04-03T${hour}:00:00Z`))
            .concat(Date.parse("2026-04-06T07:00:00Z")),
        earlier: 0,
    });
});

test("list the next occurrences up to a limit", () => {
    // take the next three of every minute, and a one-off's only one
    const minutely: Timing = { ...MONDAYS, rule: { frequency: "daily" }, every: 1 };
    const after = Date.parse("2026-04-06T10:00:00Z");
    const once: Timing = { timing: "once", startsAt: after + 60_000 };

    expect({
        minutely: Timing.next(minutely, after, 3),
        once: Timing.next(once, after, 2),
    }).toEqual({
        minutely: [1, 2, 3].map((minutes) => after + minutes * 60_000),
        once: [after + 60_000],
    });
});

test("count intervals and one-off occurrences arithmetically", () => {
    // list the two latest minutes and count the three before them
    const minutely: Timing = { timing: "interval", interval: 60_000, startsAt: 0 };
    expect([Timing.recent(minutely, 0, 300_000, 2), Timing.following(minutely, 90_000)]).toEqual([
        { due: [240_000, 300_000], earlier: 3 },
        120_000,
    ]);

    // occur once
    const once: Timing = { timing: "once", startsAt: 60_000 };
    expect([
        Timing.recent(once, 0, 60_000, 2),
        Timing.following(once, 0),
        Timing.following(once, 60_000),
    ]).toEqual([{ due: [60_000], earlier: 0 }, 60_000, undefined]);
});

test("refuse inverted timings", () => {
    const backwards: Timing = { ...MORNING, startsAt: 60_000, endsAt: 60_000 };
    expect(() => Timing.require(backwards)).toThrow(
        new RangeError("timing is invalid: it must end after its first occurrence"),
    );

    // refuse a day ending before it starts
    const inverted: Timing = { ...MONDAYS, every: 60, lastAt: "08:00" };
    expect(() => Timing.require(inverted)).toThrow(
        new RangeError("timing is invalid: its last time must not come before its first"),
    );
});
