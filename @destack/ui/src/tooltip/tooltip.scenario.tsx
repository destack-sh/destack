import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { tooltipArchiveButton } from "./tooltip.example.tsx";
import { Tooltip } from "./tooltip.tsx";

/** Show a tooltip on focus and hide it on Escape. */
export const tooltipShowOnFocus = defineScenario({
    of: Tooltip,
    interaction: viewInteraction,
    name: "showOnFocus",
    description: t`Show a tooltip at once while its trigger has the focus and hide it on Escape.`,
    from: tooltipArchiveButton,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Archive" },
            then: [{ visible: { role: "tooltip" }, is: true }],
        },
        { press: "Escape", then: [{ visible: { role: "tooltip" }, is: false }] },
    ],
});
