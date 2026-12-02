import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { sidebarNotebooks } from "./sidebar.example.tsx";
import { Sidebar } from "./sidebar.tsx";

/** Collapse and expand the sidebar with its shortcut. */
export const sidebarToggleWithShortcut = defineScenario({
    of: Sidebar,
    interaction: viewInteraction,
    name: "toggleWithShortcut",
    description: t`Collapse and expand the sidebar with its keys.`,
    from: sidebarNotebooks,
    parameters: {},
    when: [
        {
            press: "Control+b",
            then: [
                {
                    state: "expanded",
                    of: { role: "button", name: "Toggle sidebar", nth: 1 },
                    is: false,
                },
            ],
        },
        {
            press: "Control+b",
            then: [
                {
                    state: "expanded",
                    of: { role: "button", name: "Toggle sidebar", nth: 1 },
                    is: true,
                },
            ],
        },
    ],
});
