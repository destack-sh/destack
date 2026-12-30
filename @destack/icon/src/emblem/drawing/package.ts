import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `package`. */
export const packageEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 52.9 },
    parts: [
        { name: "box", kind: "body", fill: "paper", path: "M50 11.5L91.1 31.3L50 51.9L9 31.3Z" },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M9 31.3L50 51.9V95.2L12.7 75.9Q9 73.7 9 69.4Z",
        },
        {
            name: "box",
            kind: "body",
            fill: "shade",
            path: "M91.1 31.3L50 51.9V95.2L87.3 75.9Q91.1 73.7 91.1 69.4Z",
        },
        {
            name: "box",
            kind: "body",
            fill: "hue",
            path: "M28.1 21.7L42.7 14.8L84 35L69.1 42.4Z",
        },
        {
            name: "box",
            kind: "body",
            fill: "hue",
            path: "M69.1 42.4L84 35V51.9L76.5 49.9L69.1 59.2Z",
        },
        { name: "box", kind: "line", path: "M19 59L29 64.1", width: 5, isDetail: true },
    ],
    gesture: [{ shift: { x: 0, y: -10 } }],
};
