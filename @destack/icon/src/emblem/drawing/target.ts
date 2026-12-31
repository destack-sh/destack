import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `target`. */
export const targetEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 53.1, y: 49.4 },
    parts: [
        { name: "legs", kind: "rod", path: "M30 80L22 95M66 80L74 95", width: 8 },
        {
            name: "face",
            kind: "body",
            fill: "paper",
            path: "M9 52a39 39 0 1 1 78 0a39 39 0 1 1 -78 0Z",
            light: { x: 15, y: 7 },
        },
        {
            name: "ring",
            kind: "body",
            fill: "hue",
            path: "M22 52a26 26 0 1 1 52 0a26 26 0 1 1 -52 0Z",
            isFlat: true,
        },
        {
            name: "ring",
            kind: "body",
            fill: "paper",
            path: "M35 52a13 13 0 1 1 26 0a13 13 0 1 1 -26 0Z",
            isFlat: true,
        },
        { name: "arrow", kind: "rod", path: "M49 51L82 18", width: 8 },
        { name: "feather", kind: "body", fill: "hue", path: "M76 24V10L87 -1L89 11L101 13L90 24Z" },
    ],
    gesture: [{ parts: ["arrow", "feather"], turn: 9, pivot: { x: 49, y: 51 } }],
};
