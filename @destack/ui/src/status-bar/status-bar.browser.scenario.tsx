import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { StatusBar } from "./status-bar.tsx";
import { viewInteraction } from "@destack/view/scenario";
import { MORE, statusBarNarrow } from "./status-bar.scenario.tsx";

/** Send the lowest priorities to the menu in a narrow window, and list them there. */
export const statusBarOverflow = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "overflow",
    description: t`Send the lowest priorities to the menu in a narrow window, and list them there.`,
    from: statusBarNarrow,
    parameters: {},
    when: [
        {
            click: MORE,
            then: [
                {
                    names: { role: "menuitem" },
                    is: ["Workflows", "Installs", "3 of 12 selected", "Priority"],
                },
            ],
        },
    ],
});
