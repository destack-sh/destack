import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Section } from "./section.tsx";
import { sectionNarrow } from "./section.scenario.tsx";

/** Show two actions as icons in a narrow section. */
export const sectionFitActions = defineScenario({
    of: Section,
    interaction: viewInteraction,
    name: "fitActions",
    from: sectionNarrow,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Filter" },
            then: [
                { texts: { css: "[data-compact]" }, is: ["Filter", "New task"] },
                { visible: { role: "button", name: "New task" }, is: true },
            ],
        },
    ],
});
