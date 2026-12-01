import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { toasterDefault } from "./toast.example.tsx";
import { Toaster } from "./toast.tsx";

/** Move the focus to the toasts with their shortcut. */
export const toasterFocusWithShortcut = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "focusWithShortcut",
    description: t`Move the focus to the toasts with F6.`,
    from: toasterDefault,
    parameters: {},
    when: [
        { click: { role: "button", name: "Archive" }, then: [{ focused: {}, is: "Archive" }] },
        { press: "F6", then: [{ focused: {}, is: "Notifications" }] },
    ],
});
