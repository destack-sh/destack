import { argument, plural, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineObject, field, Layout, type ObjectDisplay } from "../index.ts";
import { space } from "../test/space.ts";

/** Notes by a kind, a state and the day they are due. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    scope: space,
    fields: {
        kind: field.enum(["idea", "plan"]).labeled(t`kind`),
        state: field
            .state({
                initial: "open",
                final: ["done"],
                states: { open: { title: t`Open` }, done: { title: t`Done` } },
                transitions: { finish: { from: ["open"], to: "done", permission: "write" } },
            })
            .labeled(t`state`),
        due: field.date().labeled(t`due`),
    },
});

test("fit the groups of a layout to each display", () => {
    // group by nothing, by a value and by a time
    const displays: readonly ObjectDisplay[] = [
        { kind: "list" },
        { kind: "board" },
        { kind: "chart", form: "number" },
        { kind: "chart", form: "bar" },
        { kind: "chart", form: "line" },
        { kind: "chart", form: "donut" },
    ];
    const layouts: readonly Partial<Layout>[] = [
        { orderBy: { due: "asc" } },
        { groupBy: [{ field: "kind", by: "value" }], orderBy: { due: "asc" } },
        { groupBy: [{ field: "due", by: "week" }], orderBy: { due: "asc" } },
        { groupBy: [{ field: "due", by: "week" }], orderBy: { kind: "asc" } },
    ];
    const fitted = displays.map((display) =>
        layouts.map((each) => {
            const { groupBy = [] } = note.fit({ name: "all", title: t`All`, ...each, display });

            return groupBy.map(({ field: name, by }) => `${name}:${by}`).join(" ");
        }),
    );

    expect(fitted).toEqual([
        ["", "kind:value", "due:week", ""],
        ["state:value", "kind:value", "state:value", "state:value"],
        ["", "kind:value", "due:week", "due:week"],
        ["state:value", "kind:value", "due:week", "due:week"],
        ["createdAt:relative", "createdAt:relative kind:value", "due:week", "due:week"],
        ["state:value", "kind:value", "state:value", "state:value"],
    ]);
});
