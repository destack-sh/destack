import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `webcam`. */
export const webcamEmblem: EmblemDrawing = {
    turn: -7,
    center: { x: 48.9, y: 50.8 },
    parts: [
        { name: "neck", kind: "rod", path: "M50 70V84", width: 10 },
        { name: "foot", kind: "body", fill: "hue", path: "M24 95Q24 82 38 82H62Q76 82 76 95Z" },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M15 41a35 35 0 1 1 70 0a35 35 0 1 1 -70 0Z",
            light: { x: 13, y: 7 },
        },
        {
            name: "eye",
            kind: "body",
            fill: "hue",
            path: "M28 41a19 19 0 1 1 38 0a19 19 0 1 1 -38 0Z",
            isFlat: true,
        },
        { name: "eye", kind: "mark", path: "M36.5 41a10.5 10.5 0 1 1 21 0a10.5 10.5 0 1 1 -21 0Z" },
        {
            name: "glint",
            kind: "body",
            fill: "paper",
            path: "M48.8 35a3.2 3.2 0 1 1 6.4 0a3.2 3.2 0 1 1 -6.4 0Z",
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["eye", "glint"], shift: { x: 7, y: 0 } }],
};
