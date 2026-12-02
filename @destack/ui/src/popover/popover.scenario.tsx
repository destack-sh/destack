import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { popoverRenameModal } from "./popover.example.tsx";
import { Popover } from "./popover.tsx";

/** Hand the focus back to a modal popover's trigger as it closes. */
export const popoverRefocusTriggerOnClose = defineScenario({
    of: Popover,
    interaction: viewInteraction,
    name: "refocusTriggerOnClose",
    description: t`Close a modal popover from its close button and hand the focus back to its trigger.`,
    from: popoverRenameModal,
    parameters: {},
    when: [
        {
            focus: { role: "textbox", name: "Title" },
            then: [
                { focused: {}, is: "Title" },
                { state: "expanded", of: { role: "button", name: "Rename" }, is: true },
            ],
        },
        {
            click: { role: "button", name: "Save" },
            then: [
                { focused: {}, is: "Rename" },
                { state: "expanded", of: { role: "button", name: "Rename" }, is: false },
            ],
        },
    ],
});
