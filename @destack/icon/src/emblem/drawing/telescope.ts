import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `telescope`. */
export const telescopeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.7, y: 53.7 },
    parts: [
        { name: "body", kind: "rod", path: "M46 58L32 90M50 58L64 90", width: 8 },
        { name: "body", kind: "body", fill: "hue", path: "M8.6 59.6L19 54L27 69.6L16.6 75.2Z" },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M18 53.4L66 23.6L79.4 49.4L27.6 72Z",
            light: { x: 0, y: 11 },
        },
        { name: "body", kind: "body", fill: "hue", path: "M63 18.4L74 12.4L92.6 48.4L81.4 54.2Z" },
    ],
    gesture: [{ turn: -9, pivot: { x: 50, y: 90 } }],
};
