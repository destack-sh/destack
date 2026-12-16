import { defineScenario } from "@destack/scenario";
import type { GradientJson, Paint } from "@destack/style";
import { GradientPicker, PaintPicker, PaintSwatch } from "./paint-picker.tsx";

/** A sunset sky from deep blue through pink to gold, blended round the hues. */
const SUNSET: GradientJson = {
    shape: { kind: "linear", angle: 180 },
    stops: [
        { color: "#241d9a", position: 0 },
        { color: "#f75092", position: 0.55 },
        { color: "#ffc53d", position: 1 },
    ],
    space: "oklch",
    hue: "shorter",
};

/** A glow from the top left corner, fading out. */
const GLOW: Paint = {
    kind: "gradient",
    gradient: {
        shape: { kind: "radial", center: { x: 0.2, y: 0.2 } },
        stops: [
            { color: "#ffc53d", position: 0 },
            { color: "#ffc53d00", position: 1 },
        ],
        space: "oklab",
        hue: "shorter",
    },
};

/** A card's background: a sunset sky. */
export const paintPickerDefault = defineScenario({
    of: PaintPicker,
    name: "default",
    render: (properties) => <PaintPicker {...properties} />,
    when: [{ set: { defaultValue: { kind: "gradient", gradient: SUNSET } } }],
});

/** A label's color, one color with its opacity. */
export const paintPickerSolid = defineScenario({
    of: PaintPicker,
    name: "solid",
    render: (properties) => <PaintPicker {...properties} />,
    when: [{ set: { defaultValue: { kind: "solid", color: "#0090ff99" } } }],
});

/** A page's paper, an image tiled from the top. */
export const paintPickerImage = defineScenario({
    of: PaintPicker,
    name: "image",
    render: (properties) => <PaintPicker {...properties} />,
    when: [
        {
            set: {
                defaultValue: {
                    kind: "image",
                    source: "https://images.example.com/paper.png",
                    fit: "tile",
                    position: { x: 0.5, y: 0 },
                },
            },
        },
    ],
});

/** A sunset sky's stops on their own. */
export const gradientPickerDefault = defineScenario({
    of: GradientPicker,
    name: "default",
    render: (properties) => <GradientPicker {...properties} />,
    when: [{ set: { defaultValue: SUNSET } }],
});

/** A glow, over squares where it is see-through. */
export const paintSwatchDefault = defineScenario({
    of: PaintSwatch,
    name: "default",
    render: (properties) => <PaintSwatch {...properties} />,
    when: [{ set: { paint: GLOW } }],
});
