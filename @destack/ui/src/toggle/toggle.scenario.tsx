import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Toggle } from "./toggle.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A toggle that turns bold text on and off. */
export const toggleBold = defineScenario({
    of: Toggle,
    name: "bold",
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon="letter-b" />
        </Toggle>
    ),
    when: [
        {
            set: {
                variant: "outline",
                isIconOnly: true,
                "aria-label": "Bold",
            },
        },
    ],
});

/** The bold toggle turned on. */
export const toggleBoldPressed = defineScenario({
    of: Toggle,
    name: "boldPressed",
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon="letter-b" />
        </Toggle>
    ),
    when: [
        {
            set: {
                variant: "outline",
                isIconOnly: true,
                "aria-label": "Bold",
                defaultPressed: true,
            },
        },
    ],
});

/** The toggle of the bold example. */
const bold = { role: "button", name: "Bold" };

/** Press a toggle on with Space and off with Enter. */
export const togglePressWithKeys = defineScenario({
    of: Toggle,
    interaction: viewInteraction,
    name: "pressWithKeys",
    from: toggleBold,
    parameters: {},
    when: [
        { focus: bold, then: [{ state: "pressed", of: bold, is: false }] },
        { press: " ", then: [{ state: "pressed", of: bold, is: true }] },
        { press: "Enter", then: [{ state: "pressed", of: bold, is: false }] },
    ],
});
