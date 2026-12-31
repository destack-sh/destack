import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `life-buoy`. */
export const lifeBuoyEmblem: EmblemDrawing = {
    turn: 14,
    center: { x: 49.5, y: 50.7 },
    parts: [
        {
            name: "ring",
            kind: "body",
            fill: "paper",
            path: "M10 51a40 40 0 1 1 80 0a40 40 0 1 1 -80 0ZM34 51a16 16 0 1 0 32 0a16 16 0 1 0 -32 0Z",
            light: { x: 15, y: 8 },
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M39.6 12.4A40 40 0 0 1 60.4 12.4L55.5 36A16 16 0 0 0 44.5 36Z",
            isFlat: true,
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M88.6 40.6A40 40 0 0 1 88.6 61.4L65 56.5A16 16 0 0 0 65 45.5Z",
            isFlat: true,
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M60.4 89.6A40 40 0 0 1 39.6 89.6L44.5 66A16 16 0 0 0 55.5 66Z",
            isFlat: true,
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M11.4 61.4A40 40 0 0 1 11.4 40.6L35 45.5A16 16 0 0 0 35 56.5Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 51 } }],
};
