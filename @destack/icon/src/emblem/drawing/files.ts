import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `files`. */
export const filesEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 49.3, y: 50.9 },
    parts: [
        {
            name: "back",
            kind: "body",
            fill: "shade",
            path: "M40 13.6L79.6 16Q84 16.4 83.8 20.4L80.4 74Q80 78 76 77.8L37 75.4Z",
        },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M22.6 20L51 19L70.6 38.4L71.8 82.4Q71.8 86.6 67.6 86.8L23.6 88Q19.4 88 19.2 83.8L18.2 24.2Q18.2 20.2 22.6 20Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M51 19L70.6 38.4L55.8 38.8Q51.6 38.8 51.4 34.6Z",
            isFlat: true,
        },
        { name: "line0", kind: "line", path: "M29.4 36.4L40.6 36", width: 8 },
        {
            name: "picture",
            kind: "body",
            fill: "hue",
            path: "M30 48L59 47L59.800 66L30.600 67Z",
            isFlat: true,
        },
        { name: "picture", kind: "mark", path: "M31 66L40 54.500L47 61L51.500 57L59 65.400Z" },
        { name: "text", kind: "line", path: "M31 77L49 76.400", width: 5.4 },
    ],
    gesture: [
        {
            parts: ["front", "line0", "picture", "text"],
            turn: -8,
            pivot: { x: 20, y: 88 },
            shift: { x: -3, y: 0 },
        },
    ],
};
