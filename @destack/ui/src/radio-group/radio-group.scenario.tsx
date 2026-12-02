import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { radioGroupListDensity } from "./radio-group.example.tsx";
import { RadioGroup } from "./radio-group.tsx";

/** Check radios with the arrow keys. */
export const radioGroupCheckWithArrowKeys = defineScenario({
    of: RadioGroup,
    interaction: viewInteraction,
    name: "checkWithArrowKeys",
    description: t`Move the focus to the next or previous radio with the arrow keys, checking it and wrapping at the ends.`,
    from: radioGroupListDensity,
    parameters: {},
    when: [
        {
            focus: { role: "radio", name: "Regular" },
            then: [
                { focused: {}, is: "Regular" },
                { name: { role: "radio", checked: true }, is: "Regular" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Compact" },
                { name: { role: "radio", checked: true }, is: "Compact" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Regular" },
                { name: { role: "radio", checked: true }, is: "Regular" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Compact" },
                { name: { role: "radio", checked: true }, is: "Compact" },
            ],
        },
    ],
});
