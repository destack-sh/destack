import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";

import { Voronoi } from "./voronoi.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The voronoi in the default look. */
export const voronoiDefault = defineScenario({
    of: Voronoi,
    name: "default",
    render: (properties) => <Voronoi {...properties} xstyle={styles.canvas} />,
});

/** The voronoi in the cells look. */
export const voronoiCells = defineScenario({
    of: Voronoi,
    name: "cells",
    render: (properties) => <Voronoi {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 0.5,
                speed: 0.5,
                frame: 0,
                colors: ["#ffffff"],
                stepsPerColor: 1,
                colorGlow: "#ffffff",
                colorGap: "#000000",
                distortion: 0.5,
                gap: 0.03,
                glow: 0.8,
            },
        },
    ],
});

/** The voronoi in the bubbles look. */
export const voronoiBubbles = defineScenario({
    of: Voronoi,
    name: "bubbles",
    render: (properties) => <Voronoi {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 0.75,
                speed: 0.5,
                frame: 0,
                colors: ["#83c9fb"],
                stepsPerColor: 1,
                colorGlow: "#ffffff",
                colorGap: "#ffffff",
                distortion: 0.4,
                gap: 0,
                glow: 1,
            },
        },
    ],
});

/** The voronoi in the lights look. */
export const voronoiLights = defineScenario({
    of: Voronoi,
    name: "lights",
    render: (properties) => <Voronoi {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                scale: 3.3,
                speed: 0.5,
                frame: 0,
                colors: ["#fffffffc", "#bbff00", "#00ffff"],
                colorGlow: "#ff00d0",
                colorGap: "#ff00d0",
                stepsPerColor: 2,
                distortion: 0.38,
                gap: 0.0,
                glow: 1.0,
            },
        },
    ],
});
