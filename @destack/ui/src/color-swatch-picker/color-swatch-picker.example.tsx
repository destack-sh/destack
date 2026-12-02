import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { ColorSwatchPicker, ColorSwatchPickerItem } from "./color-swatch-picker.tsx";

/** A project's color chosen from every swatch, cyan checked. */
export const colorSwatchPickerProjectColor = defineScenario({
    of: ColorSwatchPicker,
    name: "projectColor",
    description: t`A project's color chosen from every swatch, cyan checked.`,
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
    description: t`A label's color chosen from three swatches the caller lays out.`,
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
    description: t`A project's color before one is chosen.`,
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
    description: t`A label's colors, orange set on its own.`,
    render: (properties) => (
        <ColorSwatchPicker aria-label="Label color" defaultValue="cyan">
            <ColorSwatchPickerItem value="cyan" />
            <ColorSwatchPickerItem value="orange" {...properties} />
        </ColorSwatchPicker>
    ),
    when: [{ set: { disabled: true } }],
});
