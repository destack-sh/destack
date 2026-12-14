import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectViewTabs } from "./object-view.tsx";
import { objectViewTabsNarrow } from "./object-view.scenario.tsx";

/** Keep the title and the shown view in a narrow bar, and pick a folded view from its menu. */
export const objectViewTabsFold = defineScenario({
    of: ObjectViewTabs,
    interaction: viewInteraction,
    name: "fold",
    description: t`Keep the title and the shown view in a narrow bar, and pick a folded view from its menu.`,
    from: objectViewTabsNarrow,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "More" },
            then: [
                { names: { role: "tab" }, is: ["Board"] },
                {
                    names: { role: "menuitem" },
                    is: ["My tasks", "Active", "All tasks", "Backlog", "Done"],
                },
            ],
        },
        {
            click: { role: "menuitem", name: "Backlog" },
            then: [{ name: { role: "tab", selected: true }, is: "Backlog" }],
        },
    ],
});
