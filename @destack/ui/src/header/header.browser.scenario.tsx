import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Header } from "./header.tsx";
import { headerColumn, headerViews } from "./header.scenario.tsx";

/** Fit a list pane's views beside its title, the others in a menu. */
export const headerFitViews = defineScenario({
    of: Header,
    interaction: viewInteraction,
    name: "fitViews",
    description: t`Fit a list pane's views beside its title, the others in a menu.`,
    from: headerViews,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "All tasks" },
            then: [
                { visible: { role: "button", name: "Views" }, is: true },
                { visible: { role: "button", name: "More" }, is: true },
                { visible: { role: "button", name: "New task" }, is: true },
            ],
        },
        {
            click: { role: "button", name: "More" },
            then: [{ texts: { role: "menuitem" }, is: ["Filter", "Display"] }],
        },
    ],
});

/** Fit a column's actions after its views, the others in a menu. */
export const headerFitActions = defineScenario({
    of: Header,
    interaction: viewInteraction,
    name: "fitActions",
    description: t`Fit a column's actions after its views, the others in a menu.`,
    from: headerColumn,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "All tasks" },
            then: [
                { visible: { role: "button", name: "Views" }, is: true },
                { visible: { role: "button", name: "More" }, is: true },
                { visible: { role: "button", name: "New task" }, is: false },
            ],
        },
        {
            click: { role: "button", name: "More" },
            then: [{ texts: { role: "menuitem" }, is: ["Filter", "Display", "New task"] }],
        },
    ],
});
