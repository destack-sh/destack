import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectViewTabs } from "./object-view.tsx";
import { objectViewTabsNarrow } from "./object-view.scenario.tsx";

/** Fold a narrow bar's views and actions, keeping its title, and pick a folded view. */
export const objectViewTabsFold = defineScenario({
    of: ObjectViewTabs,
    interaction: viewInteraction,
    name: "fold",
    description: t`Fold a narrow bar's views and actions, keeping its title, and pick a folded view.`,
    from: objectViewTabsNarrow,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "More" },
            then: [
                { names: { role: "tab" }, is: ["My tasks", "Board"] },
                { names: { role: "button" }, is: ["More", "Filter", "Display", "New task"] },
                // show each action as a square of its icon, one size step apart
                { starts: { css: "[data-slot=header-actions] > *" }, is: [776, 812, 848] },
                {
                    names: { role: "menuitem" },
                    is: ["Active", "All tasks", "Backlog", "Done"],
                },
            ],
        },
        {
            click: { role: "menuitem", name: "Backlog" },
            then: [{ name: { role: "tab", selected: true }, is: "Backlog" }],
        },
        {
            focus: { role: "button", name: "Filter" },
            then: [{ name: { role: "tooltip" }, is: "Filter" }],
        },
    ],
});
