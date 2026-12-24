import { expect, test } from "@destack/test";
import { PlainDate, PlainMonthDay } from "./plain.ts";

test("order dates", () => {
    const dates: PlainDate[] = ["2026-10-04", "2025-12-31", "2026-02-28", "2026-10-01"];
    expect(dates.toSorted((left, right) => PlainDate.compare(left, right))).toEqual([
        "2025-12-31",
        "2026-02-28",
        "2026-10-01",
        "2026-10-04",
    ]);
});

test("compare equal days", () => {
    const day = "2026-10-04";
    expect([
        PlainDate.equals(day, "2026-10-04"),
        PlainDate.equals(day, "2026-10-05"),
        PlainDate.equals(day, undefined),
        PlainDate.equals(undefined, undefined),
    ]).toEqual([true, false, false, false]);
});

test("parse ISO dates", () => {
    // read a leap day and a year below 100, build a date from its fields, then refuse impossible ones
    const accepted = [
        "2028-02-29",
        "0099-12-31",
        "2026-02-29",
        "2026-13-01",
        "2026-1-1",
        "2100-02-29",
    ];

    expect({
        accepted: accepted.map((text) => PlainDate.safeParse(text).success),
        fields: [
            PlainDate.year("0099-12-31"),
            PlainDate.month("0099-12-31"),
            PlainDate.day("0099-12-31"),
        ],
        built: PlainDate.of(2028, 2, 29),
        refused: (() => {
            try {
                return PlainDate.of(2026, 2, 29);
            } catch (error) {
                return error;
            }
        })(),
    }).toEqual({
        accepted: [true, true, false, false, false, false],
        fields: [99, 12, 31],
        built: "2028-02-29",
        refused: new RangeError("not a date: '2026-02-29'"),
    });
});

test("move dates by units", () => {
    const moved = [
        PlainDate.add("2026-01-31", { months: 1 }),
        PlainDate.add("2028-01-31", { months: 1 }),
        PlainDate.add("2028-02-29", { years: 1 }),
        PlainDate.add("2026-12-30", { weeks: 1 }),
        PlainDate.add("2026-03-01", { days: -1 }),
        PlainDate.add("2026-01-31", { months: 1, days: 1 }),
    ].map((each) => each);

    expect(moved).toEqual([
        "2026-02-28",
        "2028-02-29",
        "2029-02-28",
        "2027-01-06",
        "2026-02-28",
        "2026-03-01",
    ]);
});

test("count days and weeks", () => {
    // the first and last weeks of a year can belong to the neighbouring year
    expect({
        until: [
            PlainDate.daysUntil("2026-11-19", "2027-01-01"),
            PlainDate.daysUntil("2026-03-01", "2026-02-01"),
        ],
        dayOfWeek: PlainDate.dayOfWeek("2026-11-19"),
        daysInMonth: [
            PlainDate.daysInMonth("2026-02-01"),
            PlainDate.daysInMonth("2028-02-01"),
            PlainDate.daysInMonth("2026-12-15"),
        ],
        weekOfYear: ["2026-01-01", "2026-12-31", "2027-01-01", "2027-01-04"].map((text) =>
            PlainDate.weekOfYear(text),
        ),
        months: [
            PlainDate.add("2026-01-01", { months: -1 }),
            PlainDate.add("2026-11-01", { years: 1, months: 2 }),
        ],
    }).toEqual({
        until: [43, -28],
        dayOfWeek: 4,
        daysInMonth: [28, 29, 31],
        weekOfYear: [1, 53, 53, 1],
        months: ["2025-12-01", "2028-01-01"],
    });
});

test("count a 400-year era", () => {
    // walk one whole era, after which the Gregorian calendar repeats, against the runtime's UTC dates
    const first = PlainDate.epochDay("1600-01-01");
    const mismatched: string[] = [];
    for (let days = first; days < first + 146_097; days += 1) {
        const expected = new Date(days * 86_400_000).toISOString().slice(0, 10);
        const date = PlainDate.fromEpochDay(days);
        if (date !== expected || PlainDate.epochDay(date) !== days) {
            mismatched.push(`${String(days)} ${date} ${expected}`);
        }
    }

    // read the first and last dates written in four digits, and refuse the day after
    expect({
        mismatched,
        first: PlainDate.fromEpochDay(PlainDate.epochDay("0000-01-01")),
        last: PlainDate.fromEpochDay(PlainDate.epochDay("9999-12-31")),
        epoch: [PlainDate.epochDay("1970-01-01"), PlainDate.epochDay("1969-12-31")],
        weekdays: ["1970-01-01", "0000-01-01", "2000-02-29"].map((date) =>
            PlainDate.dayOfWeek(date),
        ),
    }).toEqual({
        mismatched: [],
        first: "0000-01-01",
        last: "9999-12-31",
        epoch: [0, -1],
        weekdays: [4, 6, 2],
    });
    expect(() => PlainDate.fromEpochDay(PlainDate.epochDay("9999-12-31") + 1)).toThrow(
        new RangeError("not a date: '10000-01-01'"),
    );
});

test("write a day of the year in a year", () => {
    // move the leap day to the last of February in a common year
    expect([
        PlainMonthDay.in("03-14", 2027),
        PlainMonthDay.in("02-29", 2028),
        PlainMonthDay.in("02-29", 2027),
        PlainMonthDay.of("1988-03-14"),
    ]).toEqual(["2027-03-14", "2028-02-29", "2027-02-28", "03-14"]);

    // take a day some year has, and no other text
    const days = ["01-31", "02-29", "02-30", "04-31", "13-01", "00-10", "3-14", "1988-03-14"];
    expect(days.filter((day) => PlainMonthDay.safeParse(day).success)).toEqual(["01-31", "02-29"]);
});
