import { defineScenario } from "@destack/scenario";
import { layoutInteraction } from "@destack/view/scenario";
import { PanelMenuButton } from "./panel.tsx";
import { panelNotebooks } from "./panel.scenario.tsx";

/** A nested entry's icon under its parent's title. */
export const panelMenuButtonNested = defineScenario({
    of: PanelMenuButton,
    interaction: layoutInteraction,
    name: "nested",
    from: panelNotebooks,
    parameters: {},
    then: [
        // start a child's icon under its parent's title
        {
            starts: {
                css: ":is([data-slot=panel-menu-button], [data-slot=panel-menu-sub-button]) > [data-slot=icon]",
            },
            is: [20, 44],
        },
    ],
});
