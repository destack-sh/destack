import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `sun`. */
export const sunEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.6 },
    parts: [
        {
            name: "rays",
            kind: "body",
            fill: "hue",
            path: "M50 0L60.5 17.7L79.4 9.5L77.5 30L97.6 34.5L84 50L97.6 65.5L77.5 70L79.4 90.5L60.5 82.3L50 100L39.5 82.3L20.6 90.5L22.5 70L2.4 65.5L16 50L2.4 34.5L22.5 30L20.6 9.5L39.5 17.7Z",
        },
        {
            name: "face",
            kind: "body",
            fill: "paper",
            path: "M23 50a27 27 0 1 1 54 0a27 27 0 1 1 -54 0Z",
            light: { x: 11, y: 6 },
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 50 } }],
};
