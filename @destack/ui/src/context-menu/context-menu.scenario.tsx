import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { contextMenuNoteCardActions } from "./context-menu.example.tsx";
import { ContextMenu } from "./context-menu.tsx";

/** Open a context menu at the pointer. */
export const contextMenuOpenAtPointer = defineScenario({
    of: ContextMenu,
    interaction: viewInteraction,
    name: "openAtPointer",
    description: t`Open a context menu at the pointer onto its first item.`,
    from: contextMenuNoteCardActions,
    parameters: {},
    when: [
        {
            click: { text: "Groceries: milk, bread, apples" },
            button: "secondary",
            position: { x: 40, y: 120 },
        },
    ],
    then: [
        { attribute: "data-popover-open", of: { role: "menu" }, is: "undefined" },
        { attribute: "style", of: { role: "menu" }, is: "--x-left: 40px; --x-top: 120px;" },
        { focused: {}, is: "Open" },
    ],
});
