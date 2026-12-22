import { now } from "@destack/db";
import { me } from "../declare/variable.ts";
import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ObjectGroup, Layout, LayoutArrangement } from "./layout.ts";

test("key groups apart by value", () => {
    // tell a missing value, a text and a number apart, even where they print alike
    const values = [null, "null", "1", 1];
    const keys = values.map(
        (value) =>
            new ObjectGroup({ by: "status", value, rows: [], object: undefined, outer: undefined })
                .key,
    );

    expect(keys).toEqual(["null", '"null"', '"1"', "1"]);
});

test("key an inner group after its outer group", () => {
    // key the assignee's group inside the started group by both values
    const outer = new ObjectGroup(
        { by: "status", value: "started", rows: [], object: undefined, outer: undefined },
        (group) => [
            new ObjectGroup({
                by: "assignee",
                value: "ada",
                rows: [],
                object: undefined,
                outer: group,
            }),
        ],
    );
    const [inner] = outer.groups;

    expect([inner?.key, inner?.chain.map((each) => each.by)]).toEqual([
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
        const layout = Layout.parse({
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
    const layout = Layout.parse({
        name: "active",
        title: t`Active`,
        where: { status: "todo" },
        groupBy: ["status"],
        collapsed: ['"done"'],
        display: { kind: "list" },
    });
    const own = LayoutArrangement.of(layout);
    const person = { display: { kind: "table" } } satisfies LayoutArrangement;

    // keep the layout as it is under its own, and drop its grouping and folds under the person's
    expect(own).toEqual({ groupBy: ["status"], collapsed: ['"done"'], display: { kind: "list" } });
    expect(LayoutArrangement.apply(layout, own)).toEqual(layout);
    expect(LayoutArrangement.apply(layout, person)).toEqual({
        name: "active",
        title: layout.title,
        where: { status: "todo" },
        display: { kind: "table" },
    });
});

test("declare a layout over its reader and the time it runs", () => {
    // declare one's own boards due before today
    const today = now.start("day");
    const layout = Layout.of({
        name: "mine",
        title: t`Mine`,
        display: { kind: "table" },
        where: { owner: { id: me.id }, dueAt: { lt: today } },
    });

    // read the condition with its placeholders, which bind where the layout runs
    expect(layout.where).toEqual({
        owner: { id: { placeholder: "me.id" } },
        dueAt: { lt: { placeholder: today.placeholder } },
    });
});

/** List every object, and some under a title. */
function list(title: string): Layout[] {
    return [
        { name: "all", title: "All", display: { kind: "list" } },
        { name: "open", title, display: { kind: "list" } },
    ];
}

test("reuse the layouts that stay the same", () => {
    // list two layouts, then the same ones read again, then one of them changed
    const first = list("Open");
    const again = Layout.reuse(first, list("Open"));
    const changed = Layout.reuse(first, list("Doing"));

    expect([again === first, changed.map((each, index) => each === first[index])]).toEqual([
        true,
        [true, false],
    ]);
});
