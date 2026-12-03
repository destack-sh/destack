import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { Metaballs } from "./metaballs.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The metaballs in the default look. */
export const metaballsDefault = defineScenario({
    of: Metaballs,
    name: "default",
    description: t`Metaballs in the default look.`,
    render: (properties) => <Metaballs {...properties} xstyle={styles.canvas} />,
});

/** The metaballs in the ink drops look. */
export const metaballsInkDrops = defineScenario({
    of: Metaballs,
    name: "inkDrops",
    description: t`Metaballs in the ink drops look.`,
    render: (properties) => <Metaballs {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 1,
                speed: 2,
                frame: 0,
                colorBack: "#ffffff00",
                colors: ["#000000"],
                count: 18,
                size: 0.1,
            },
        },
    ],
});

/** The metaballs in the background look. */
export const metaballsBackground = defineScenario({
    of: Metaballs,
    name: "background",
    description: t`Metaballs in the background look.`,
    render: (properties) => <Metaballs {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 0.5,
                frame: 0,
                colors: ["#ae00ff", "#00ff95", "#ffc105"],
                colorBack: "#2a273f",
                count: 13,
                size: 0.81,
                scale: 4.0,
                rotation: 0,
                offsetX: -0.3,
            },
        },
    ],
});

/** The metaballs in the solar look. */
export const metaballsSolar = defineScenario({
    of: Metaballs,
    name: "solar",
    description: t`Metaballs in the solar look.`,
    render: (properties) => <Metaballs {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                speed: 1,
                frame: 0,
                colors: ["#ffc800", "#ff5500", "#ffc105"],
                colorBack: "#102f84",
                count: 7,
                size: 0.75,
                scale: 1,
            },
        },
    ],
});
