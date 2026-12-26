import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import {
    breadcrumbHeader,
    breadcrumbLongTrail,
    breadcrumbShortTrail,
} from "./breadcrumb.scenario.tsx";
import { Breadcrumb } from "./index.ts";

/** Fill a header's row, so that a button after the trail stands at the row's end. */
export const breadcrumbFill = defineScenario({
    of: Breadcrumb,
    interaction: viewInteraction,
    name: "fill",
    from: breadcrumbHeader,
    parameters: {},
    then: [{ style: "width", of: { css: "[data-slot=overflow]" }, is: "300px" }],
});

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

/** Fold the only step above a page into a back arrow, which follows its link. */
export const breadcrumbGoBack = defineScenario({
    of: Breadcrumb,
    interaction: viewInteraction,
    name: "goBack",
    from: breadcrumbShortTrail,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Notebooks" },
            then: [
                { visible: { css: "[data-slot=breadcrumb-link]" }, is: false },
                { visible: { css: "[data-slot=breadcrumb-page]" }, is: true },
            ],
        },
        { click: { role: "button", name: "Notebooks" } },
    ],
});
