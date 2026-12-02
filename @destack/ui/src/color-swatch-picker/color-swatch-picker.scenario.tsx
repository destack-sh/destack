import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { colorSwatchPickerLabelColor } from "./color-swatch-picker.example.tsx";
import { ColorSwatchPicker } from "./color-swatch-picker.tsx";

/** Choose swatches with the arrow keys. */
export const colorSwatchPickerChooseWithArrowKeys = defineScenario({
    of: ColorSwatchPicker,
    interaction: viewInteraction,
    name: "chooseWithArrowKeys",
    description: t`Move the focus between swatches with the arrow keys, choosing each, and stop at the ends.`,
    from: colorSwatchPickerLabelColor,
    parameters: {},
    when: [
        {
            focus: { role: "option", name: "purple" },
            then: [
                { focused: {}, is: "purple" },
                { name: { role: "option", selected: true }, is: "purple" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "orange" },
                { name: { role: "option", selected: true }, is: "orange" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "cyan" },
                { name: { role: "option", selected: true }, is: "cyan" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "cyan" },
                { name: { role: "option", selected: true }, is: "cyan" },
            ],
        },
    ],
});
