import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `truck`. */
export const truckEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 47.3, y: 54 },
    parts: [
        {
            name: "cab",
            kind: "body",
            fill: "hue",
            path: "M58 35H77Q81 35 83 38L95 55Q97 58 97 62V79H58Z",
        },
        { name: "window", kind: "body", fill: "paper", path: "M69 45H77L85 57H69Z", isFlat: true },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M8 16L58 16Q63 16 63 21L63 74Q63 79 58 79L8 79Q3 79 3 74L3 21Q3 16 8 16Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "wheel",
            kind: "body",
            fill: "paper",
            path: "M13 80a13 13 0 1 1 26 0a13 13 0 1 1 -26 0Z",
        },
        {
            name: "wheel",
            kind: "body",
            fill: "paper",
            path: "M63 80a13 13 0 1 1 26 0a13 13 0 1 1 -26 0Z",
        },
        {
            name: "wheel",
            kind: "mark",
            path: "M21.5 80a4.5 4.5 0 1 1 9 0a4.5 4.5 0 1 1 -9 0ZM71.5 80a4.5 4.5 0 1 1 9 0a4.5 4.5 0 1 1 -9 0Z",
        },
    ],
    gesture: [{ feel: "pass", shift: { x: 125, y: 0 } }],
};
