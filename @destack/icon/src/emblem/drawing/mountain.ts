import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `mountain`. */
export const mountainEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51, y: 51.2 },
    parts: [
        { name: "pole", kind: "rod", path: "M50 34V6", width: 8 },
        { name: "flag", kind: "body", fill: "hue", path: "M51 3H82L74 12.500L82 22H51Z" },
        {
            name: "rock",
            kind: "body",
            fill: "hue",
            path: "M46 90L70 47Q74 41 78 47L98 84Q100 90 94 90Z",
        },
        {
            name: "peak",
            kind: "body",
            fill: "paper",
            path: "M5 90Q-1 90 2 84L45 33Q50 27 55 33L86 84Q88 90 82 90Z",
            light: { x: 12, y: 0 },
        },
        { name: "snow", kind: "line", path: "M27 56L37 62L45 53L54 63L66 54", width: 5.6 },
    ],
    gesture: [{ parts: ["flag"], turn: -14, pivot: { x: 50, y: 13 } }],
};
