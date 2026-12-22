import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { breadcrumbLongTrail } from "./breadcrumb.scenario.tsx";
import { Breadcrumb } from "./index.ts";

/** Fold a trail's steps from the second on, and list them in its menu. */
export const breadcrumbFoldSteps = defineScenario({
    of: Breadcrumb,
    interaction: viewInteraction,
    name: "foldSteps",
    from: breadcrumbLongTrail,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "More" },
            then: [
                { texts: { role: "menuitem" }, is: ["Trips", "Portugal", "Spring"] },
                { visible: { role: "link", name: "Notebooks" }, is: true },
                { visible: { role: "link", name: "Lisbon" }, is: true },
                { visible: { role: "button", name: "Share" }, is: true },
            ],
        },
    ],
});
