import { now } from "@destack/db";
import { me } from "../declare/variable.ts";
import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ObjectGroup, ObjectView, ObjectViewArrangement } from "./view.ts";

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

test("place a moved row after the row before the next", () => {
    // move b before d, to the end, and to the start
    const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
    const group = ObjectGroup.all(rows);
    const places = [group.after("b", "d"), group.after("b", undefined), group.after("b", "a")];

    expect(places).toEqual(["c", "d", null]);
});

test("refuse a next row the group does not have", () => {
    const group = ObjectGroup.all([{ id: "a" }]);

    expect(() => group.after("a", "z")).toThrow(
        new TypeError("row 'z' is missing: the group has no such row"),
    );
});

test("arrange a view in place of its own arrangement", () => {
    // read the view's own arrangement, then a person's without grouping or folds
    const view = ObjectView.parse({
        name: "active",
        title: t`Active`,
        where: { status: "todo" },
        groupBy: ["status"],
        collapsed: ['"done"'],
        layout: { kind: "list" },
    });
    const own = ObjectViewArrangement.of(view);
    const person = { layout: { kind: "table" } } satisfies ObjectViewArrangement;

    // keep the view as it is under its own, and drop its grouping and folds under the person's
    expect(own).toEqual({ groupBy: ["status"], collapsed: ['"done"'], layout: { kind: "list" } });
    expect(ObjectViewArrangement.apply(view, own)).toEqual(view);
    expect(ObjectViewArrangement.apply(view, person)).toEqual({
        name: "active",
        title: view.title,
        where: { status: "todo" },
        layout: { kind: "table" },
    });
});

test("declare a view over its reader and the time it runs", () => {
    // declare one's own boards due before today
    const today = now.start("day");
    const view = ObjectView.of({
        name: "mine",
        title: t`Mine`,
        layout: { kind: "table" },
        where: { owner: { id: me.id }, dueAt: { lt: today } },
    });

    // read the condition with its placeholders, which bind where the view runs
    expect(view.where).toEqual({
        owner: { id: { placeholder: "me.id" } },
        dueAt: { lt: { placeholder: today.placeholder } },
    });
});
