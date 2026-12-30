import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `search`. */
export const searchEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.7, y: 50.6 },
    parts: [
        { name: "body", kind: "rod", path: "M65.9 66.9L88.5 91.3", width: 10 },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M10.5 43.1a32.8 32.8 0 1 1 65.5 0a32.8 32.8 0 1 1 -65.5 0Z",
            light: { x: 10, y: 8 },
        },
        { name: "body", kind: "line", path: "M26.3 40.9Q28.6 29.1 39.4 25.5", width: 5.6 },
    ],
    gesture: [{ shift: { x: -8, y: -8 } }],
};
