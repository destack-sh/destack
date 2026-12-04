import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ObjectGroup, ObjectView, ObjectViewArrangement } from "./view.ts";

test("key groups apart by value", () => {
    // tell a missing value, a text and a number apart, even where they print alike
    const values = [null, "null", "1", 1];
    const keys = values.map((value) => ObjectGroup.key({ value, rows: [], object: undefined }));

    expect(keys).toEqual(["null", '"null"', '"1"', "1"]);
});

test("place a moved row after the row before the next", () => {
    // move b before d, to the end, and to the start
    const rows = ["a", "b", "c", "d"].map((id) => ({ id }));
    const group = { value: null, rows, object: undefined };
    const places = [
        ObjectGroup.after(group, "b", "d"),
        ObjectGroup.after(group, "b", undefined),
        ObjectGroup.after(group, "b", "a"),
    ];

    expect(places).toEqual(["c", "d", null]);
});

test("refuse a next row the group does not have", () => {
    const group = { value: null, rows: [{ id: "a" }], object: undefined };

    expect(() => ObjectGroup.after(group, "a", "z")).toThrow(
        new TypeError("row 'z' is missing: the group has no such row"),
    );
});

test("arrange a view in place of its own arrangement", () => {
    // read the view's own arrangement, then a person's without grouping or folds
    const view = ObjectView.parse({
        name: "active",
        title: t`Active`,
        where: { status: "todo" },
        groupBy: "status",
        collapsed: ['"done"'],
        layout: { kind: "list" },
    });
    const own = ObjectViewArrangement.of(view);
    const person = { layout: { kind: "table" } } satisfies ObjectViewArrangement;

    // keep the view as it is under its own, and drop its grouping and folds under the person's
    expect(own).toEqual({ groupBy: "status", collapsed: ['"done"'], layout: { kind: "list" } });
    expect(ObjectViewArrangement.apply(view, own)).toEqual(view);
    expect(ObjectViewArrangement.apply(view, person)).toEqual({
        name: "active",
        title: view.title,
        where: { status: "todo" },
        layout: { kind: "table" },
    });
});
