import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `stethoscope`. */
export const stethoscopeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51.1, y: 48.2 },
    parts: [
        {
            name: "tube",
            kind: "rod",
            path: "M24 9H13V32A22 22 0 0 0 57 32V9H46M35 54V70A21 21 0 0 0 77 70V58",
            width: 9,
        },
        {
            name: "chest",
            kind: "body",
            fill: "hue",
            path: "M59 45a18 18 0 1 1 36 0a18 18 0 1 1 -36 0Z",
        },
        {
            name: "chest",
            kind: "body",
            fill: "paper",
            path: "M68 45a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z",
            light: { x: 4, y: 0 },
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["chest"], shift: { x: 0, y: 7 } }],
};
