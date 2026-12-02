import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { toasterDefault, toasterInDialog } from "./toast.example.tsx";
import { Toaster } from "./toast.tsx";

/** The one toast shown. */
const toast = { css: "[data-slot=toast]:not([data-leaving], [data-limited])" };

/** Swipe a toast away with a finger. */
export const toasterSwipeAway = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "swipeAway",
    description: t`Show a toast, swipe it toward its edge with a finger and see it dismissed.`,
    from: toasterDefault,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        { click: { role: "button", name: "Archive" }, then: [{ count: toast, is: 1 }] },
        { pointerMove: toast, position: { x: 40, y: 20 } },
        { pointerDown: {} },
        {
            pointerMove: toast,
            position: { x: 240, y: 20 },
            then: [{ attribute: "data-swiping", of: toast, is: "" }],
        },
        { pointerUp: {}, then: [{ count: toast, is: 0 }] },
    ],
});

/** Undo a removal from a toast while the dialog that removed it stays open. */
export const toasterUndoInDialog = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "undoInDialog",
    description: t`Remove a member in an open dialog, then undo it from the toast above the dialog.`,
    from: toasterInDialog,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Members" },
            then: [{ count: { css: "[data-slot=member]" }, is: 3 }],
        },
        {
            click: { css: "[data-slot=member]:first-child button" },
            then: [
                { count: { css: "[data-slot=member]" }, is: 2 },
                { count: toast, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Undo" },
            then: [
                { count: { css: "[data-slot=member]" }, is: 3 },
                { visible: { role: "dialog", name: "Members" }, is: true },
            ],
        },
    ],
});
