import { now } from "@destack/db";
import { me } from "../declare/variable.ts";
import { ObjectChartForm } from "../display/chart.ts";
import { Random } from "@destack/environment";
import { SimulatedRandom } from "@destack/environment/simulation";
import { t } from "@destack/locale";
import { PlainDate, TimeZone } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Period, ObjectGroup, Layout, LayoutArrangement } from "./layout.ts";

test("key groups apart by value", () => {
    // tell a missing value, a text and a number apart, even where they print alike
    const values = [null, "null", "1", 1];
    const keys = values.map(
        (value) =>
            new ObjectGroup({
                field: "status",
                value,
                rows: [],
                object: undefined,
                outer: undefined,
            }).key,
    );

    expect(keys).toEqual(["null", '"null"', '"1"', "1"]);
});

test("key an inner group after its outer group", () => {
    // key the assignee's group inside the started group by both values
    const outer = new ObjectGroup(
        { field: "status", value: "started", rows: [], object: undefined, outer: undefined },
        (group) => [
            new ObjectGroup({
                field: "assignee",
                value: "ada",
                rows: [],
                object: undefined,
                outer: group,
            }),
        ],
    );
    const [inner] = outer.groups;

    expect([inner?.key, inner?.chain.map((each) => each.field)]).toEqual([
        '"started"/"ada"',
        ["status", "assignee"],
    ]);
});

test("chain no field for the one group of every object", () => {
    expect(ObjectGroup.all([]).chain).toEqual([]);
});

test("show empty groups on a board by default", () => {
    // read each display by level and option
    const shown = (["board", "list"] as const).map((kind) => {
        const layout = Layout.of({
            name: "all",
            title: t`All`,
            groupBy: ["status"],
            display: { kind },
        });

        return [
            Layout.showsEmptyGroups(layout),
            Layout.showsEmptyGroups(layout, 1),
            Layout.showsEmptyGroups({ ...layout, hasEmptyGroups: false }),
            Layout.showsEmptyGroups({ ...layout, hasEmptyGroups: true }),
        ];
    });

    expect(shown).toEqual([
        [true, false, false, true],
        [false, false, false, true],
    ]);
});

test("arrange a layout in place of its own arrangement", () => {
    // read the layout's own arrangement, then a person's without grouping or folds
    const layout = Layout.of({
        name: "active",
        title: t`Active`,
        where: { status: "todo" },
        badge: {},
        isStart: true,
        groupBy: ["status"],
        collapsed: ['"done"'],
        display: { kind: "list" },
    });
    const own = LayoutArrangement.of(layout);
    const person = { display: { kind: "table" } } satisfies LayoutArrangement;

    // keep the layout as it is under its own, and drop its grouping and folds under the person's
    expect(own).toEqual({
        groupBy: [{ field: "status", by: "value" }],
        collapsed: ['"done"'],
        display: { kind: "list" },
    });
    expect(LayoutArrangement.apply(layout, own)).toEqual(layout);
    expect(LayoutArrangement.apply(layout, person)).toEqual({
        name: "active",
        title: layout.title,
        where: { status: "todo" },
        badge: {},
        isStart: true,
        display: { kind: "table" },
    });
});

test("declare a layout over its reader and the time it runs", () => {
    // declare one's own boards, counting those due before today
    const today = now.start("day");
    const layout = Layout.of({
        name: "mine",
        title: t`Mine`,
        display: { kind: "table" },
        where: { owner: { id: me.id } },
        badge: { where: { dueAt: { lt: today } }, isUrgent: true },
    });

    // tell what is the reader's own from what runs at a time alone
    const due = Layout.of({
        name: "due",
        title: t`Due`,
        display: { kind: "table" },
        where: { dueAt: { lt: today } },
    });
    expect([layout, due].map((each) => Layout.isPersonal(each))).toEqual([true, false]);

    // read the conditions with their placeholders, which bind where the layout runs
    expect(layout.where).toEqual({ owner: { id: { placeholder: "me.id" } } });
    expect(layout.badge).toEqual({
        where: { dueAt: { lt: { placeholder: today.placeholder } } },
        isUrgent: true,
    });
});

/** Midday in Zurich on Thursday, 1 October 2026. */
const NOON = Date.parse("2026-10-01T10:00:00Z");

/** The week of Switzerland. */
const WEEK = { firstDay: 1, weekend: [6, 7], minimalDays: 4 } as const;

/** Midday in Zurich on Tuesday, 15 December 2026. */
const MID_DECEMBER = Date.parse("2026-12-15T11:00:00Z");

/** Sort dates in a direction, missing ones last. */
function sorted(dates: readonly (string | null)[], direction: "asc" | "desc"): (string | null)[] {
    const present = dates.filter((date) => date !== null).toSorted();
    const missing = dates.filter((date) => date === null);

    return [...(direction === "asc" ? present : present.toReversed()), ...missing];
}

/** Declare a layout grouped by a period. */
function layoutBy(field: string, by: Period, orderBy: Layout["orderBy"] = { [field]: "asc" }) {
    return Layout.of({
        name: "all",
        title: "All",
        groupBy: [{ field, by }],
        orderBy,
        display: { kind: "list" },
    });
}

/** List the groups of some values. */
function split(by: Period, values: readonly (string | number | null)[], time = NOON) {
    const rows = values.map((due) => ({ due }));

    const today = TimeZone.date("Europe/Zurich", time);
    const locale = { timeZone: "Europe/Zurich", week: WEEK } as const;

    return Layout.split(layoutBy("due", by), rows, today, locale).map((group) => [
        group.value,
        group.rows.map((row) => row.due),
    ]);
}

test("split dates by how near today they are", () => {
    // split dates around today
    const days = [
        ["2026-08-31", "2026-09-23"],
        ["2026-09-24", "2026-09-29"],
        ["2026-09-30"],
        ["2026-10-01"],
        ["2026-10-02"],
        ["2026-10-03", "2026-10-08"],
        ["2026-10-09"],
    ];

    expect(split("relative", [...days.flat(), null])).toEqual([
        ["2026-08-01", ["2026-08-31"]],
        ["2026-09-01", ["2026-09-23"]],
        ["last-7-days", ["2026-09-24", "2026-09-29"]],
        ["yesterday", ["2026-09-30"]],
        ["today", ["2026-10-01"]],
        ["tomorrow", ["2026-10-02"]],
        ["next-7-days", ["2026-10-03", "2026-10-08"]],
        ["later-this-month", ["2026-10-09"]],
        [null, [null]],
    ]);
});

test("split sorted dates into groups in their order", () => {
    // draw dates on both sides of today, some of them twice and some missing
    const random = new SimulatedRandom(7);
    const draws = Array.from({ length: 20 }, () =>
        Array.from({ length: 1 + Random.int(random, 40) }, () => {
            const days = Random.int(random, 121) - 60;

            return days === 60 ? null : PlainDate.add("2026-12-15", { days });
        }),
    );

    // read the groups of each draw in order, by every period and direction
    const directions = ["asc", "desc"] as const;
    const cases = Period.options.flatMap((by) =>
        directions.flatMap((direction) =>
            draws
                .map((dates) => sorted(dates, direction))
                .map((dates) => ({ by, direction, dates, groups: split(by, dates, MID_DECEMBER) })),
        ),
    );
    const wrong = cases.filter(({ dates, groups }) => {
        const read = groups.flatMap(([, members]) => members);

        return JSON.stringify(read) !== JSON.stringify(dates);
    });

    expect(wrong.slice(0, 1)).toEqual([]);
});

test("split dates by their day, week, month and year", () => {
    const dates = ["2025-12-31", "2026-09-27", "2026-09-28", "2026-10-01"];
    const periods = ["day", "week", "month", "year"] as const;

    expect(periods.map((by) => split(by, dates).map(([value]) => value))).toEqual([
        dates,
        ["2025-12-29", "2026-09-21", "2026-09-28"],
        ["2025-12-01", "2026-09-01", "2026-10-01"],
        ["2025-01-01", "2026-01-01"],
    ]);
});

test("split times by the day of the time zone, moving on at midnight", () => {
    // split times around midnight in Zurich
    const midnight = Date.parse("2026-09-30T22:00:00Z");
    const times = [midnight - 60_000, midnight];

    expect([split("relative", times), split("relative", times, NOON + 86_400_000)]).toEqual([
        [
            ["yesterday", [times[0]]],
            ["today", [times[1]]],
        ],
        [
            ["last-7-days", [times[0]]],
            ["yesterday", [times[1]]],
        ],
    ]);
});

test("leave the groups in place as a list reads on from the middle of a day", () => {
    // split a day read in two parts
    const hours = [1, 13, 14, 20, 30].map((hour) => NOON - hour * 3_600_000);
    const first = split("relative", hours.slice(0, 3));
    const whole = split("relative", hours);

    expect([first, whole]).toEqual([
        [
            ["today", hours.slice(0, 1)],
            ["yesterday", hours.slice(1, 3)],
        ],
        [
            ["today", hours.slice(0, 1)],
            ["yesterday", hours.slice(1, 5)],
        ],
    ]);
});

test("split a chart's periods", () => {
    const groupBy = [
        { field: "due", by: "week" },
        { field: "status", by: "value" },
    ];
    const layout = { ...layoutBy("due", "week"), groupBy, display: { kind: "chart", form: "bar" } };

    expect(Layout.parse(layout).groupBy).toEqual([
        { field: "due", by: "week" },
        { field: "status", by: "value" },
    ]);
});

/** List the chart forms that a layout's groups allow. */
function formsOf(layout: object): readonly string[] {
    return ObjectChartForm.options.filter(
        (form) => Layout.safeParse({ ...layout, display: { kind: "chart", form } }).success,
    );
}

test("group a chart by what the form draws", () => {
    const time = layoutBy("due", "week");
    const value = { ...time, groupBy: [{ field: "status", by: "value" }] };

    expect(formsOf(time)).toEqual(["number", "bar", "line", "area"]);
    expect(formsOf(value)).toEqual(["number", "bar", "donut"]);
});

test("refuse a time that shares its groups, a sort by another field, and a board", () => {
    const layout = layoutBy("due", "week");
    const refused = [
        {
            ...layout,
            groupBy: [
                { field: "status", by: "value" },
                { field: "due", by: "week" },
            ],
        },
        { ...layout, orderBy: { title: "asc" } },
        { ...layout, orderBy: {} },
        { ...layout, display: { kind: "board" } },
    ].map((each) => Layout.safeParse(each).error?.issues.map(({ message }) => message));

    expect(refused).toEqual([
        ["a layout groups its objects by a time alone, a chart by a time first"],
        ["a layout sorts its objects first by the time it groups by"],
        ["a layout sorts its objects first by the time it groups by"],
        ["a board layout groups its objects by a field"],
    ]);
});
