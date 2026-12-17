import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, type ObjectView } from "@destack/object";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { ObjectDisplay, ObjectDisplayChildren, ObjectDisplayGrouping } from "./object-display.tsx";

/** A note, nested under another note, with how much it matters. */
const note = defineObject({
    name: "note",
    plural: "notes",
    title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
    scope: Scope.universe.id,
    fields: {
        /** What the note says. */
        title: field.string(schema.string()).labeled(t.context("label")`title`),
        /** How much the note matters. */
        priority: field
            .integer({
                1: { title: t.context("option")`High` },
                2: { title: t.context("option")`Low` },
            })
            .labeled(t.context("label")`priority`),
    },
    traits: [nested({ in: "self", optional: true, delete: "trash", add: "write" })],
});

/** Read whether the grouping and the tree choice take a pick under a view. */
function picks(view: ObjectView): { grouping: boolean; tree: boolean } {
    // render the choices of grouping and of children
    const { container } = render(() => (
        <ObjectDisplay object={note} view={view} onViewChange={() => undefined}>
            <ObjectDisplayGrouping />
            <ObjectDisplayChildren />
        </ObjectDisplay>
    ));
    const [grouping, children] = container.querySelectorAll("select");
    const tree = children?.querySelector<HTMLOptionElement>("option[value=tree]");

    return { grouping: grouping?.disabled === false, tree: tree?.disabled === false };
}

test("refuse a tree inside groups", () => {
    // offer no tree while grouped, and no grouping while a tree shows
    const list = { name: "notes", title: t`Notes`, layout: { kind: "list" } } as const;

    expect({
        grouped: picks({ ...list, groupBy: ["priority"] }),
        tree: picks({ ...list, children: "tree" }),
        flat: picks({ ...list, children: "flat" }),
    }).toEqual({
        grouped: { grouping: true, tree: false },
        tree: { grouping: false, tree: true },
        flat: { grouping: true, tree: true },
    });
});
