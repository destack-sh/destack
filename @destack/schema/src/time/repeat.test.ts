import { expect, test } from "@destack/test";
import type { PlainDate } from "./plain.ts";
import { Repeat } from "./repeat.ts";

/** Every second week on Tuesday and Sunday. */
const RULES = [{ frequency: "weekly" as const, interval: 2, byDay: [{ day: 2 }, { day: 7 }] }];

/** List the dates of a repeat in the first quarter of 2027, absent for none. */
function list(each: Repeat | undefined, from: PlainDate): PlainDate[] | undefined {
    return each === undefined ? undefined : Repeat.dates(each, from, "2027-01-01", "2027-03-31");
}

test("add and skip dates of a repeat", () => {
    const repeat: Repeat = {
        rules: RULES,
        firstDay: 1,
        added: ["2027-01-20", "2028-01-01"],
        skipped: ["2027-01-10"],
    };

    expect(Repeat.dates(repeat, "2027-01-05", "2027-01-01", "2027-01-31")).toEqual([
        "2027-01-05",
        "2027-01-19",
        "2027-01-20",
        "2027-01-24",
    ]);
});

test("count weeks from the repeat's own first day", () => {
    // start the week on Monday, then on Sunday
    const dates = [1, 7].map((firstDay) =>
        Repeat.dates(
            { rules: RULES, firstDay, added: [], skipped: [] },
            "2027-01-05",
            "2027-01-01",
            "2027-01-31",
        ),
    );

    expect(dates).toEqual([
        ["2027-01-05", "2027-01-10", "2027-01-19", "2027-01-24"],
        ["2027-01-05", "2027-01-17", "2027-01-19", "2027-01-31"],
    ]);
});

test("keep the added dates after the rules end", () => {
    // split on an added date after the last rule's
    const repeat: Repeat = {
        rules: [{ frequency: "weekly", until: "2027-01-18" }],
        firstDay: 1,
        added: ["2027-02-20", "2027-03-01"],
        skipped: [],
    };
    const first = "2027-01-04";
    const { before, after } = Repeat.split(repeat, first, "2027-02-20");
    const range = ["2027-01-01", "2027-12-31"] as const;

    expect({
        before: Repeat.dates(before, first, ...range),
        after: after === undefined ? undefined : Repeat.dates(after, "2027-02-20", ...range),
    }).toEqual({
        before: ["2027-01-04", "2027-01-11", "2027-01-18"],
        after: ["2027-02-20", "2027-03-01"],
    });
    expect(() => Repeat.split(repeat, first, first)).toThrow(
        new RangeError("repeat from '2027-01-04' cannot split at '2027-01-04'"),
    );
});

test("skip, split and move a repeat", () => {
    // repeat on six Mondays with one more day and one left out
    const repeat: Repeat = {
        rules: [{ frequency: "weekly", byDay: [{ day: 1 }], count: 6 }],
        firstDay: 1,
        added: ["2027-01-20"],
        skipped: ["2027-01-11"],
    };
    const first = "2027-01-04";
    const { before, after } = Repeat.split(repeat, first, "2027-01-18");

    expect({
        skipped: list(Repeat.skip(repeat, "2027-01-20"), first),
        before: list(before, first),
        after: list(after, "2027-01-18"),
        moved: list(Repeat.move(repeat, first, "2027-01-05"), "2027-01-05"),
        ended: Repeat.split(repeat, first, "2027-02-15").after,
    }).toEqual({
        skipped: ["2027-01-04", "2027-01-18", "2027-01-25", "2027-02-01", "2027-02-08"],
        before: ["2027-01-04"],
        after: ["2027-01-18", "2027-01-20", "2027-01-25", "2027-02-01", "2027-02-08"],
        moved: ["2027-01-05", "2027-01-19", "2027-01-21", "2027-01-26", "2027-02-02", "2027-02-09"],
        ended: undefined,
    });
});
