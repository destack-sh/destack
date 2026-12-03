import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { GodRays } from "./god-rays.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The god rays in the default look. */
export const godRaysDefault = defineScenario({
    of: GodRays,
    name: "default",
    description: t`God rays in the default look.`,
    render: (properties) => <GodRays {...properties} xstyle={styles.canvas} />,
});

/** The god rays in the warp look. */
export const godRaysWarp = defineScenario({
    of: GodRays,
    name: "warp",
    description: t`God rays in the warp look.`,
    render: (properties) => <GodRays {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                colorBack: "#000000",
                colorBloom: "#222288",
                colors: ["#ff47d4", "#ff8c00", "#ffffff"],
                density: 0.45,
                spotty: 0.15,
                midIntensity: 0.4,
                midSize: 0.33,
                intensity: 0.79,
                bloom: 0.4,
                speed: 2,
                frame: 0,
            },
        },
    ],
});

/** The god rays in the linear look. */
export const godRaysLinear = defineScenario({
    of: GodRays,
    name: "linear",
    description: t`God rays in the linear look.`,
    render: (properties) => <GodRays {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                offsetX: 0.2,
                offsetY: -0.8,
                colorBack: "#000000",
                colorBloom: "#eeeeee",
                colors: ["#ffffff1f", "#ffffff3d", "#ffffff29"],
                density: 0.41,
                spotty: 0.25,
                midSize: 0.1,
                midIntensity: 0.75,
                intensity: 0.79,
                bloom: 1,
                speed: 0.5,
                frame: 0,
            },
        },
    ],
});

/** The god rays in the ether look. */
export const godRaysEther = defineScenario({
    of: GodRays,
    name: "ether",
    description: t`God rays in the ether look.`,
    render: (properties) => <GodRays {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                offsetX: -0.6,
                colorBack: "#090f1d",
                colorBloom: "#ffffff",
                colors: ["#148effa6", "#c4dffebe", "#232a47"],
                density: 0.03,
                spotty: 0.77,
                midSize: 0.1,
                midIntensity: 0.6,
                intensity: 0.6,
                bloom: 0.6,
                speed: 1,
                frame: 0,
            },
        },
    ],
});
