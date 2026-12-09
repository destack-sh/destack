import * as style from "@destack/style";
import { t } from "@destack/locale";
import { HUES } from "@destack/style";
import { defineScenario } from "@destack/scenario";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal } from "@destack/view";
import { Button } from "../button/index.ts";
import { ColorSwatchPicker } from "../color-swatch-picker/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import {
    ColorArea,
    ColorEyeDropper,
    ColorField,
    ColorPicker,
    ColorSlider,
    ColorSwatch,
} from "./color-picker.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the examples. */
const styles = style.create({
    row: {
        display: "flex",
        gap: space[2],
    },
    content: {
        width: "auto",
    },
});

/** A color's area, hue and text. */
export const colorPickerAccent = defineScenario({
    of: ColorPicker,
    name: "accent",
    description: t`A color's area, hue and text.`,
    render: (properties) => <ColorPicker {...properties} />,
    when: [{ set: { defaultValue: "#f76b15" } }],
});

/** A label's color in a popover, with presets and the screen's colors. */
export const colorPickerLabel = defineScenario({
    of: ColorPicker,
    name: "label",
    description: t`A label's color in a popover, with its opacity, presets and the screen's colors.`,
    render: (properties) => {
        const [color, setColor] = createSignal("#0090ff");

        return (
            <Popover defaultOpen>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button {...attributes} variant="outline">
                            <ColorSwatch color={color()} />
                            <bdi>{color()}</bdi>
                        </Button>
                    )}
                />
                <PopoverContent xstyle={styles.content} aria-label="Color">
                    <ColorPicker
                        {...properties}
                        value={color()}
                        onValueChange={(next) => void setColor(next)}
                    >
                        <ColorArea />
                        <ColorSlider channel="hue" />
                        <ColorSlider channel="alpha" />
                        <div {...style.attrs(styles.row)}>
                            <ColorField />
                            <ColorEyeDropper />
                        </div>
                        <ColorSwatchPicker
                            aria-label="Presets"
                            colors={HUES.slice(1)}
                            columns={9}
                        />
                    </ColorPicker>
                </PopoverContent>
            </Popover>
        );
    },
});

/** A color as people see it, by its lightness, chroma and hue. */
export const colorPickerPerceived = defineScenario({
    of: ColorPicker,
    name: "perceived",
    description: t`A color as people see it: lightness and chroma, the hue, and each as a number.`,
    render: (properties) => (
        <ColorPicker defaultValue="oklch(69% 0.19 45)" format="oklch" {...properties}>
            <ColorArea colorSpace="oklch" />
            <ColorSlider colorSpace="oklch" channel="hue" />
            <div {...style.attrs(styles.row)}>
                <ColorField colorSpace="oklch" channel="lightness" />
                <ColorField colorSpace="oklch" channel="chroma" />
                <ColorField colorSpace="oklch" channel="hue" />
            </div>
            <ColorField />
        </ColorPicker>
    ),
});

/** The channels of a color as sliders. */
export const colorPickerChannels = defineScenario({
    of: ColorPicker,
    name: "channels",
    description: t`Red, green and blue as sliders.`,
    render: (properties) => (
        <ColorPicker defaultValue="#30a46c" {...properties}>
            <ColorSlider colorSpace="rgb" channel="red" />
            <ColorSlider colorSpace="rgb" channel="green" />
            <ColorSlider colorSpace="rgb" channel="blue" />
        </ColorPicker>
    ),
});

/** An accent's saturation and brightness, its hue kept. */
export const colorAreaDefault = defineScenario({
    of: ColorArea,
    name: "default",
    description: t`An accent's saturation and brightness, its hue kept.`,
    render: (properties) => (
        <ColorPicker defaultValue="#f76b15">
            <ColorArea {...properties} />
        </ColorPicker>
    ),
});

/** An accent's hue as a slider. */
export const colorSliderDefault = defineScenario({
    of: ColorSlider,
    name: "default",
    description: t`An accent's hue as a slider.`,
    render: (properties) => (
        <ColorPicker defaultValue="#f76b15">
            <ColorSlider channel="hue" {...properties} />
        </ColorPicker>
    ),
});

/** An accent written out to edit. */
export const colorFieldDefault = defineScenario({
    of: ColorField,
    name: "default",
    description: t`An accent written out to edit.`,
    render: (properties) => (
        <ColorPicker defaultValue="#f76b15">
            <ColorField aria-label="Accent" {...properties} />
        </ColorPicker>
    ),
});

/** A label's color, over squares where it is see-through. */
export const colorSwatchDefault = defineScenario({
    of: ColorSwatch,
    name: "default",
    description: t`A label's color, over squares where it is see-through.`,
    render: (properties) => <ColorSwatch {...properties} />,
    when: [{ set: { color: "rgb(0 144 255 / 60%)" } }],
});

/** The text of the color. */
const field = { css: "[data-slot=color-field]" };

/** Press the middle of the area, step by the keys, and type a color. */
export const colorPickerPick = defineScenario({
    of: ColorPicker,
    interaction: viewInteraction,
    name: "pick",
    description: t`Press the middle of the area, step by the keys, and type a color.`,
    from: colorPickerAccent,
    parameters: {},
    when: [
        { click: { css: "[data-slot=color-area-paint]" } },
        { press: "ArrowRight" },
        { fill: field, value: "30a46c" },
        { press: "Enter" },
    ],
});
