import textBIcon from "@destack/icon/phosphor/text-b";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Toggle } from "./toggle.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A toggle that turns bold text on and off. */
export const toggleBold = defineScenario({
    of: Toggle,
    name: "bold",
    description: t`A toggle that turns bold text on and off.`,
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon={textBIcon} />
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
    description: t`The bold toggle turned on.`,
    render: (properties) => (
        <Toggle {...properties}>
            <Icon icon={textBIcon} />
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
    description: t`Press a toggle on with Space and off again with Enter.`,
    from: toggleBold,
    parameters: {},
    when: [
        { focus: bold, then: [{ state: "pressed", of: bold, is: false }] },
        { press: " ", then: [{ state: "pressed", of: bold, is: true }] },
        { press: "Enter", then: [{ state: "pressed", of: bold, is: false }] },
    ],
});
