import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import * as style from "@destack/style";

import { DotGrid } from "./dot-grid.tsx";

/** The size every example draws at. */
const styles = style.create({
    canvas: { width: "100%", height: "20rem" },
});

/** The dot grid in the default look. */
export const dotGridDefault = defineScenario({
    of: DotGrid,
    name: "default",
    description: t`Dot grid in the default look.`,
    render: (properties) => <DotGrid {...properties} xstyle={styles.canvas} />,
});

/** The dot grid in the triangles look. */
export const dotGridTriangles = defineScenario({
    of: DotGrid,
    name: "triangles",
    description: t`Dot grid in the triangles look.`,
    render: (properties) => <DotGrid {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                colorBack: "#ffffff",
                colorFill: "#ffffff",
                colorStroke: "#808080",
                size: 5,
                gapX: 32,
                gapY: 32,
                strokeWidth: 1,
                sizeRange: 0,
                opacityRange: 0,
                shape: "triangle",
            },
        },
    ],
});

/** The dot grid in the tree line look. */
export const dotGridTreeLine = defineScenario({
    of: DotGrid,
    name: "treeLine",
    description: t`Dot grid in the tree line look.`,
    render: (properties) => <DotGrid {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                colorBack: "#f4fce7",
                colorFill: "#052e19",
                colorStroke: "#000000",
                size: 8,
                gapX: 20,
                gapY: 90,
                strokeWidth: 0,
                sizeRange: 1,
                opacityRange: 0.6,
                shape: "circle",
            },
        },
    ],
});

/** The dot grid in the wallpaper look. */
export const dotGridWallpaper = defineScenario({
    of: DotGrid,
    name: "wallpaper",
    description: t`Dot grid in the wallpaper look.`,
    render: (properties) => <DotGrid {...properties} xstyle={styles.canvas} />,
    when: [
        {
            set: {
                colorBack: "#204030",
                colorFill: "#000000",
                colorStroke: "#bd955b",
                size: 9,
                gapX: 32,
                gapY: 32,
                strokeWidth: 1,
                sizeRange: 0,
                opacityRange: 0,
                shape: "diamond",
            },
        },
    ],
});
