import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `scale`. */
export const scaleEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.7, y: 53 },
    parts: [
        { name: "post", kind: "rod", path: "M50 20V84", width: 9 },
        { name: "beam", kind: "rod", path: "M17 33L83 19", width: 8 },
        { name: "knob", kind: "body", fill: "hue", path: "M41 22a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z" },
        {
            name: "cords",
            kind: "body",
            fill: "paper",
            path: "M17 34L32 62H4ZM83 20L97 47H69Z",
            isFlat: true,
        },
        {
            name: "pan",
            kind: "body",
            fill: "paper",
            path: "M-1 61H37Q35 78 18 78T-1 61Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "pan",
            kind: "body",
            fill: "paper",
            path: "M64 46H102Q100 63 83 63T64 46Z",
            light: { x: 9, y: 0 },
        },
        { name: "foot", kind: "body", fill: "hue", path: "M27 94Q27 82 39 82H61Q73 82 73 94Z" },
    ],
    gesture: [
        { feel: "swing", parts: ["beam", "cords", "pan"], turn: -13, pivot: { x: 50, y: 24 } },
    ],
};
