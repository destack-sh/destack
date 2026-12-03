import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";
import { SAMPLE_IMAGE } from "../shader/sample.ts";
import { HalftoneDots } from "./halftone-dots.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The halftone dots in the default look. */
export const halftoneDotsDefault = defineScenario({
    of: HalftoneDots,
    name: "default",
    description: t`Halftone dots in the default look.`,
    render: (properties) => (
        <HalftoneDots {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
});

/** The halftone dots in the led screen look. */
export const halftoneDotsLedScreen = defineScenario({
    of: HalftoneDots,
    name: "ledScreen",
    description: t`Halftone dots in the led screen look.`,
    render: (properties) => (
        <HalftoneDots {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorBack: "#000000",
                colorFront: "#29ff7b",
                size: 0.5,
                radius: 1.5,
                contrast: 0.3,
                originalColors: false,
                inverted: false,
                grainMixer: 0,
                grainOverlay: 0,
                grainSize: 0.5,
                grid: "square",
                type: "soft",
            },
        },
    ],
});

/** The halftone dots in the mosaic look. */
export const halftoneDotsMosaic = defineScenario({
    of: HalftoneDots,
    name: "mosaic",
    description: t`Halftone dots in the mosaic look.`,
    render: (properties) => (
        <HalftoneDots {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorBack: "#000000",
                colorFront: "#b2aeae",
                size: 0.6,
                radius: 2,
                contrast: 0.01,
                originalColors: true,
                inverted: false,
                grainMixer: 0,
                grainOverlay: 0,
                grainSize: 0.5,
                grid: "hex",
                type: "classic",
            },
        },
    ],
});

/** The halftone dots in the round and square look. */
export const halftoneDotsRoundAndSquare = defineScenario({
    of: HalftoneDots,
    name: "roundAndSquare",
    description: t`Halftone dots in the round and square look.`,
    render: (properties) => (
        <HalftoneDots {...properties} image={SAMPLE_IMAGE} xstyle={styles.canvas} />
    ),
    when: [
        {
            set: {
                fit: "cover",
                speed: 0,
                frame: 0,
                colorBack: "#141414",
                colorFront: "#ff8000",
                size: 0.8,
                radius: 1,
                contrast: 1,
                originalColors: false,
                inverted: true,
                grainMixer: 0.05,
                grainOverlay: 0.3,
                grainSize: 0.5,
                grid: "square",
                type: "holes",
            },
        },
    ],
});
