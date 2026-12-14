import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { Sidebar } from "./sidebar.tsx";
import { sidebarNotebooks } from "./sidebar.scenario.tsx";

/** Start a group's label where its rows start. */
export const sidebarAlignLabel = defineScenario({
    of: Sidebar,
    interaction: viewInteraction,
    name: "alignLabel",
    description: t`Start the notebooks' label where the row of trips starts.`,
    from: sidebarNotebooks,
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                {
                    starts: {
                        css: "[data-slot=sidebar-group-label], [data-slot=sidebar-menu-button]",
                    },
                    is: [16, 16],
                },
            ],
        },
    ],
});
