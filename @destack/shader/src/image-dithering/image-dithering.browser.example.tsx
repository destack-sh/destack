import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { SAMPLE_IMAGE } from "../shader/sample.ts";
import { ImageDithering } from "./image-dithering.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The image dithering in the default look. */
export const imageDitheringDefault = defineScenario({
    of: ImageDithering,
    name: "default",
    description: t`Image dithering in the default look.`,
    render: (properties) => (
        <ImageDithering {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
});

/** The image dithering in the retro look. */
export const imageDitheringRetro = defineScenario({
    of: ImageDithering,
    name: "retro",
    description: t`Image dithering in the retro look.`,
    render: (properties) => (
        <ImageDithering {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorFront: "#eeeeee",
                colorBack: "#5452ff",
                colorHighlight: "#eeeeee",
                type: "2x2",
                size: 3,
                colorSteps: 1,
                originalColors: true,
                inverted: false,
            },
        },
    ],
});

/** The image dithering in the noise look. */
export const imageDitheringNoise = defineScenario({
    of: ImageDithering,
    name: "noise",
    description: t`Image dithering in the noise look.`,
    render: (properties) => (
        <ImageDithering {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorFront: "#a2997c",
                colorBack: "#000000",
                colorHighlight: "#ededed",
                type: "random",
                size: 1,
                colorSteps: 1,
                originalColors: false,
                inverted: false,
            },
        },
    ],
});

/** The image dithering in the natural look. */
export const imageDitheringNatural = defineScenario({
    of: ImageDithering,
    name: "natural",
    description: t`Image dithering in the natural look.`,
    render: (properties) => (
        <ImageDithering {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorFront: "#ffffff",
                colorBack: "#000000",
                colorHighlight: "#ffffff",
                type: "8x8",
                size: 2,
                colorSteps: 5,
                originalColors: true,
                inverted: false,
            },
        },
    ],
});
