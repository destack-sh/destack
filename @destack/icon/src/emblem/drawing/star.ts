import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `star`. */
export const starEmblem: EmblemDrawing = {
    turn: -6,
    center: { x: 50, y: 51 },
    parts: [
        {
            name: "star",
            kind: "body",
            fill: "hue",
            path: "M45.5 9Q50 1 54.5 9L64 29Q66 33 70 33.500L91 36.500Q99 38 93.5 44L78 60Q75 63 75.8 67L79 88Q80 97 72 93L54 83.500Q50 81.5 46 83.500L28 93Q20 97 21 88L24.2 67Q25 63 22 60L6.5 44Q1 38 9 36.500L30 33.500Q34 33 36 29Z",
            light: { x: 13, y: 13 },
        },
        {
            name: "face",
            kind: "mark",
            path: "M36.8 50a4.2 4.2 0 1 1 8.4 0a4.2 4.2 0 1 1 -8.4 0ZM54.8 50a4.2 4.2 0 1 1 8.4 0a4.2 4.2 0 1 1 -8.4 0Z",
        },
        { name: "face", kind: "line", path: "M43 62Q50 68 57 62", width: 4.6 },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 53 } }],
};
