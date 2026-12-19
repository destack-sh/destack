import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { wiki } from "../../tests/fixture/wiki.ts";

/** The wiki's trash, which no type of it allows, as an empty phase. */
export const objectPhaseEmpty = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "empty",
    parameters: {},
    when: [{ set: { path: "/phases", query: { phase: "trashed" } } }],
    then: [
        { count: { role: "heading", name: "Trash" }, is: 1 },
        { count: { text: "Trash is empty" }, is: 1 },
    ],
});
