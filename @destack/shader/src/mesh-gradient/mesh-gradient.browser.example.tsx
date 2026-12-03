import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { MeshGradient } from "./mesh-gradient.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The mesh gradient in the default look. */
export const meshGradientDefault = defineScenario({
    of: MeshGradient,
    name: "default",
    description: t`Mesh gradient in the default look.`,
    render: (properties) => <MeshGradient {...properties} xstyle={styles.canvas} />,
});

/** The mesh gradient in the purple look. */
export const meshGradientPurple = defineScenario({
    of: MeshGradient,
    name: "purple",
    description: t`Mesh gradient in the purple look.`,
    render: (properties) => <MeshGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 0.6,
                frame: 0,
                colors: ["#aaa7d7", "#3c2b8e"],
                distortion: 1,
                swirl: 1,
                grainMixer: 0,
                grainOverlay: 0,
            },
        },
    ],
});

/** The mesh gradient in the beach look. */
export const meshGradientBeach = defineScenario({
    of: MeshGradient,
    name: "beach",
    description: t`Mesh gradient in the beach look.`,
    render: (properties) => <MeshGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 0.1,
                frame: 0,
                colors: ["#bcecf6", "#00aaff", "#00f7ff", "#ffd447"],
                distortion: 0.8,
                swirl: 0.35,
                grainMixer: 0,
                grainOverlay: 0,
            },
        },
    ],
});

/** The mesh gradient in the ink look. */
export const meshGradientInk = defineScenario({
    of: MeshGradient,
    name: "ink",
    description: t`Mesh gradient in the ink look.`,
    render: (properties) => <MeshGradient {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 1,
                frame: 0,
                colors: ["#ffffff", "#000000"],
                distortion: 1,
                swirl: 0.2,
                rotation: 90,
                grainMixer: 0,
                grainOverlay: 0,
            },
        },
    ],
});
