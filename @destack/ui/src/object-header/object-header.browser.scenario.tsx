import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { objectHeaderProject } from "./object-header.scenario.tsx";
import { ObjectHeader } from "./object-header.tsx";

/** The tile that opens the icon's picker. */
const trigger = { role: "button", name: "Change icon" };

/** Show a project's head, then open its icon's picker on the icons. */
export const objectHeaderOpen = defineScenario({
    of: ObjectHeader,
    interaction: viewInteraction,
    name: "open",
    description: t`Show a project's head, then open its icon's picker on the icons.`,
    from: objectHeaderProject,
    parameters: {},
    when: [
        {
            click: trigger,
            then: [
                { count: { role: "heading", name: "Launch the new site" }, is: 1 },
                { count: { role: "grid", name: "Icons" }, is: 1 },
            ],
        },
    ],
});
