import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { Dithering } from "./dithering.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The dithering in the default look. */
export const ditheringDefault = defineScenario({
    of: Dithering,
    name: "default",
    description: t`Dithering in the default look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
});

/** The dithering in the sine wave look. */
export const ditheringSineWave = defineScenario({
    of: Dithering,
    name: "sineWave",
    description: t`Dithering in the sine wave look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 1,
                frame: 0,
                colorBack: "#730d54",
                colorFront: "#00becc",
                shape: "wave",
                type: "4x4",
                size: 11,
                scale: 1.2,
            },
        },
    ],
});

/** The dithering in the bugs look. */
export const ditheringBugs = defineScenario({
    of: Dithering,
    name: "bugs",
    description: t`Dithering in the bugs look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 1,
                frame: 0,
                colorBack: "#000000",
                colorFront: "#008000",
                shape: "dots",
                type: "random",
                size: 9,
            },
        },
    ],
});

/** The dithering in the ripple look. */
export const ditheringRipple = defineScenario({
    of: Dithering,
    name: "ripple",
    description: t`Dithering in the ripple look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "contain",
                speed: 1,
                frame: 0,
                colorBack: "#603520",
                colorFront: "#c67953",
                shape: "ripple",
                type: "2x2",
                size: 3,
            },
        },
    ],
});

/** The dithering in the swirl look. */
export const ditheringSwirl = defineScenario({
    of: Dithering,
    name: "swirl",
    description: t`Dithering in the swirl look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "contain",
                speed: 1,
                frame: 0,
                colorBack: "#00000000",
                colorFront: "#47a8e1",
                shape: "swirl",
                type: "8x8",
                size: 2,
            },
        },
    ],
});

/** The dithering in the warp look. */
export const ditheringWarp = defineScenario({
    of: Dithering,
    name: "warp",
    description: t`Dithering in the warp look.`,
    render: (properties) => <Dithering {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                fit: "contain",
                speed: 1,
                frame: 0,
                colorBack: "#301c2a",
                colorFront: "#56ae6c",
                shape: "warp",
                type: "4x4",
                size: 2.5,
            },
        },
    ],
});
