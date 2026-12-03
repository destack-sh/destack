import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { GrainGradient } from "./grain-gradient.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The grain gradient in the default look. */
export const grainGradientDefault = defineScenario({
    of: GrainGradient,
    name: "default",
    description: t`Grain gradient in the default look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
});

/** The grain gradient in the wave look. */
export const grainGradientWave = defineScenario({
    of: GrainGradient,
    name: "wave",
    description: t`Grain gradient in the wave look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "none",
                speed: 1,
                frame: 0,
                colorBack: "#000a0f",
                colors: ["#c4730b", "#bdad5f", "#d8ccc7"],
                softness: 0.7,
                intensity: 0.15,
                noise: 0.5,
                shape: "wave",
            },
        },
    ],
});

/** The grain gradient in the dots look. */
export const grainGradientDots = defineScenario({
    of: GrainGradient,
    name: "dots",
    description: t`Grain gradient in the dots look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "none",
                scale: 0.6,
                speed: 1,
                frame: 0,
                colorBack: "#0a0000",
                colors: ["#6f0000", "#0080ff", "#f2ebc9", "#33cc33"],
                softness: 1,
                intensity: 1,
                noise: 0.7,
                shape: "dots",
            },
        },
    ],
});

/** The grain gradient in the truchet look. */
export const grainGradientTruchet = defineScenario({
    of: GrainGradient,
    name: "truchet",
    description: t`Grain gradient in the truchet look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "none",
                speed: 1,
                frame: 0,
                colorBack: "#0a0000",
                colors: ["#6f2200", "#eabb7c", "#39b523"],
                softness: 0,
                intensity: 0.2,
                noise: 1,
                shape: "truchet",
            },
        },
    ],
});

/** The grain gradient in the ripple look. */
export const grainGradientRipple = defineScenario({
    of: GrainGradient,
    name: "ripple",
    description: t`Grain gradient in the ripple look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 0.5,
                speed: 1,
                frame: 0,
                colorBack: "#140a00",
                colors: ["#6f2d00", "#88ddae", "#2c0b1d"],
                softness: 0.5,
                intensity: 0.5,
                noise: 0.5,
                shape: "ripple",
            },
        },
    ],
});

/** The grain gradient in the blob look. */
export const grainGradientBlob = defineScenario({
    of: GrainGradient,
    name: "blob",
    description: t`Grain gradient in the blob look.`,
    render: (properties) => <GrainGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 1.3,
                speed: 1,
                frame: 0,
                colorBack: "#0f0e18",
                colors: ["#3e6172", "#a49b74", "#568c50"],
                softness: 0,
                intensity: 0.15,
                noise: 0.5,
                shape: "blob",
            },
        },
    ],
});
