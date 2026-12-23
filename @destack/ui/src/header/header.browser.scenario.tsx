import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Header } from "./header.tsx";
import { headerColumn, headerViews } from "./header.scenario.tsx";

/** Fit a list pane's actions as icons beside its title and views, none of them in a menu. */
export const headerFitViews = defineScenario({
    of: Header,
    interaction: viewInteraction,
    name: "fitViews",
    from: headerViews,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "All tasks" },
            then: [
                { visible: { role: "button", name: "Layouts" }, is: true },
                { visible: { role: "button", name: "More" }, is: false },
                { visible: { role: "button", name: "Filter" }, is: true },
                { visible: { role: "button", name: "Display" }, is: true },
                { visible: { role: "button", name: "New task" }, is: true },
                { count: { css: "[data-compact]" }, is: 3 },
            ],
        },
    ],
});

/** Fit a column's actions after its views, the others in a menu. */
export const headerFitActions = defineScenario({
    of: Header,
    interaction: viewInteraction,
    name: "fitActions",
    from: headerColumn,
    parameters: {},
    when: [
        {
            focus: { role: "tab", name: "All tasks" },
            then: [
                { visible: { role: "button", name: "Layouts" }, is: true },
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
