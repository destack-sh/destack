import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { SimplexNoise } from "./simplex-noise.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The simplex noise in the default look. */
export const simplexNoiseDefault = defineScenario({
    of: SimplexNoise,
    name: "default",
    description: t`Simplex noise in the default look.`,
    render: (properties) => <SimplexNoise {...properties} xstyle={styles.canvas} />,
});

/** The simplex noise in the bubblegum look. */
export const simplexNoiseBubblegum = defineScenario({
    of: SimplexNoise,
    name: "bubblegum",
    description: t`Simplex noise in the bubblegum look.`,
    render: (properties) => <SimplexNoise {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 2,
                frame: 0,
                colors: ["#ffffff", "#ff9e9e", "#5f57ff", "#00f7ff"],
                stepsPerColor: 1,
                softness: 1.0,
                scale: 1.6,
            },
        },
    ],
});

/** The simplex noise in the spots look. */
export const simplexNoiseSpots = defineScenario({
    of: SimplexNoise,
    name: "spots",
    description: t`Simplex noise in the spots look.`,
    render: (properties) => <SimplexNoise {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 0.6,
                frame: 0,
                colors: ["#ff7b00", "#f9ffeb", "#320d82"],
                stepsPerColor: 1,
                softness: 0.0,
                scale: 1.0,
            },
        },
    ],
});

/** The simplex noise in the first contact look. */
export const simplexNoiseFirstContact = defineScenario({
    of: SimplexNoise,
    name: "firstContact",
    description: t`Simplex noise in the first contact look.`,
    render: (properties) => <SimplexNoise {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 2,
                frame: 0,
                colors: ["#e8cce6", "#120d22", "#442c44", "#e6baba", "#fff5f5"],
                stepsPerColor: 2,
                softness: 0.0,
                scale: 0.2,
            },
        },
    ],
});
