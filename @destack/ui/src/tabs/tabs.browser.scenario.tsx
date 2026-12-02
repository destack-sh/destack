import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { tabsFiles } from "./tabs.example.tsx";
import { Tabs } from "./tabs.tsx";

/** Select a tab that drags by pressing it, and go on by the keys. */
export const tabsPressDraggable = defineScenario({
    of: Tabs,
    interaction: viewInteraction,
    name: "pressDraggable",
    description: t`Select a tab that drags by pressing it, and go on by the keys.`,
    from: tabsFiles,
    parameters: {},
    when: [
        {
            click: { role: "tab", name: "plan.md" },
            then: [
                { name: { role: "tab", selected: true }, is: "plan.md" },
                { text: { role: "tabpanel" }, is: "plan.md" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "timeline.tsx" },
                { name: { role: "tab", selected: true }, is: "timeline.tsx" },
            ],
        },
    ],
});
