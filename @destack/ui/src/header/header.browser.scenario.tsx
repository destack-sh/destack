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
                { starts: { role: "button", name: "Views" }, is: [418] },
                { starts: { role: "button", name: "More" }, is: [474] },
                { starts: { role: "button", name: "New task" }, is: [517] },
            ],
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
                { starts: { role: "button", name: "Views" }, is: [305] },
                { starts: { role: "button", name: "More" }, is: [345] },
                { starts: { role: "button", name: "New task" }, is: [] },
            ],
        },
    ],
});
