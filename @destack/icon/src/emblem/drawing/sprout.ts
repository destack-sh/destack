import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `sprout`. */
export const sproutEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 49.4 },
    parts: [
        { name: "stem", kind: "rod", path: "M50 56V32", width: 9 },
        {
            name: "leaf1",
            kind: "body",
            fill: "paper",
            path: "M50 40Q46 10 10 12Q12 44 50 40Z",
            light: { x: 10, y: 0 },
        },
        { name: "leaf2", kind: "body", fill: "hue", path: "M50 32Q54 2 90 4Q88 36 50 32Z" },
        {
            name: "pot",
            kind: "body",
            fill: "paper",
            path: "M22 62H78L72 95H28Z",
            light: { x: 13, y: 0 },
        },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M19 53L81 53Q85 53 85 57L85 65Q85 69 81 69L19 69Q15 69 15 65L15 57Q15 53 19 53Z",
        },
    ],
    gesture: [
        { feel: "swing", parts: ["leaf1"], turn: 10, pivot: { x: 50, y: 40 } },
        { feel: "swing", parts: ["leaf2"], turn: -10, pivot: { x: 50, y: 32 } },
    ],
};
