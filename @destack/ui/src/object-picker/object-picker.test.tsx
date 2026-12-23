import { defineObject, field, RelationGraph } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { MountRoot, render, testMount } from "@destack/view/test";
import { ObjectPickerValues } from "./index.ts";

/** A card, whose size a picker shows beside its title. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    scope: Scope.universe.id,
    fields: {
        size: field.string().labeled(t.context("label")`size`),
    },
});

test("show the values of the view's own types alone", () => {
    // show a card's size in a view that opens cards, and in one that does not
    const choice = {
        value: card.reference(Scope.universe.id, "card-01996ab0-0000-7000-8000-000000000001"),
        title: "Plan",
        card: { size: "Large" },
    };
    const shown = [[card], []].map((objects) => {
        const { container } = render(() => (
            <MountRoot mount={{ ...testMount(null), relations: new RelationGraph(objects) }}>
                <ObjectPickerValues choice={choice} />
            </MountRoot>
        ));

        return container.textContent;
    });

    expect(shown).toEqual(["Large", ""]);
});
