import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Toggle } from "./toggle.tsx";
import { toggleBold } from "./toggle.example.tsx";

/** The toggle of the bold example. */
const bold = { role: "button", name: "Bold" };

/** Press a toggle on with Space and off with Enter. */
export const togglePressWithKeys = defineScenario({
    of: Toggle,
    interaction: viewInteraction,
    name: "pressWithKeys",
    description: t`Press a toggle on with Space and off again with Enter.`,
    from: toggleBold,
    parameters: {},
    when: [
        { focus: bold, then: [{ state: "pressed", of: bold, is: false }] },
        { press: " ", then: [{ state: "pressed", of: bold, is: true }] },
        { press: "Enter", then: [{ state: "pressed", of: bold, is: false }] },
    ],
});
