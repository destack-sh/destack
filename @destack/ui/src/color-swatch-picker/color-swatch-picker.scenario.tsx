import { defineScenario } from "@destack/scenario";
import { ColorSwatchPicker, ColorSwatchPickerItem } from "./color-swatch-picker.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A project's color chosen from every swatch, cyan checked. */
export const colorSwatchPickerProjectColor = defineScenario({
    of: ColorSwatchPicker,
    name: "projectColor",
    render: (properties) => <ColorSwatchPicker {...properties} />,
    when: [
        {
            set: {
                defaultValue: "cyan",
                "aria-label": "Project color",
            },
        },
    ],
});

/** A label's color chosen from three swatches the caller lays out. */
export const colorSwatchPickerLabelColor = defineScenario({
    of: ColorSwatchPicker,
    name: "labelColor",
    render: (properties) => (
        <ColorSwatchPicker {...properties}>
            <ColorSwatchPickerItem value="cyan" />
            <ColorSwatchPickerItem value="orange" />
            <ColorSwatchPickerItem value="purple" />
        </ColorSwatchPicker>
    ),
    when: [
        {
            set: {
                name: "color",
                defaultValue: "purple",
                "aria-label": "Label color",
            },
        },
    ],
});

/** A project's color before one is chosen. */
export const colorSwatchPickerProjectColorUnset = defineScenario({
    of: ColorSwatchPicker,
    name: "projectColorUnset",
    render: (properties) => <ColorSwatchPicker {...properties} />,
    when: [
        {
            set: {
                "aria-label": "Project color",
            },
        },
    ],
});

/** A label's colors, orange set on its own. */
export const colorSwatchPickerItemDefault = defineScenario({
    of: ColorSwatchPickerItem,
    name: "default",
    render: (properties) => (
        <ColorSwatchPicker aria-label="Label color" defaultValue="cyan">
            <ColorSwatchPickerItem value="cyan" />
            <ColorSwatchPickerItem value="orange" {...properties} />
        </ColorSwatchPicker>
    ),
    when: [{ set: { disabled: true } }],
});

/** Choose swatches with the arrow keys. */
export const colorSwatchPickerChooseWithArrowKeys = defineScenario({
    of: ColorSwatchPicker,
    interaction: viewInteraction,
    name: "chooseWithArrowKeys",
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
