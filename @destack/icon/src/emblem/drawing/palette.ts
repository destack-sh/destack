import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `palette`. */
export const paletteEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.2, y: 48.3 },
    parts: [
        {
            name: "palette",
            kind: "body",
            fill: "paper",
            path: "M46 23.4C25 22.8 9.4 37.4 10.2 56.6C11 75.6 26.4 89 44.6 88C53.4 87.4 55.4 81.4 53.2 75.4C50.6 68.4 56 63.8 63 64.2L73.4 64.8C82.6 65 88 58.8 87 50.2C84.8 34 67 24 46 23.4Z",
            light: { x: 15, y: 6 },
        },
        {
            name: "dab0",
            kind: "mark",
            path: "M22.2 58a7.2 7.2 0 1 1 14.4 0a7.2 7.2 0 1 1 -14.4 0Z",
        },
        {
            name: "dab1",
            kind: "mark",
            path: "M32.199999999999996 40a7.2 7.2 0 1 1 14.4 0a7.2 7.2 0 1 1 -14.4 0Z",
        },
        {
            name: "dab2",
            kind: "mark",
            path: "M29.799999999999997 75a5.6 5.6 0 1 1 11.2 0a5.6 5.6 0 1 1 -11.2 0Z",
        },
        {
            name: "brush",
            kind: "body",
            fill: "band",
            path: "M91.6 9.4Q93.6 11.2 92.2 13.4L73.8 40.4L64.8 33.8L87 9Q89.4 7.4 91.6 9.4Z",
        },
        {
            name: "brush",
            kind: "body",
            fill: "hue",
            path: "M73.8 40.4L64.8 33.8Q55.8 43 56.4 56.8Q69.4 53 73.8 40.4Z",
        },
    ],
    gesture: [{ parts: ["brush"], shift: { x: -7, y: 6 } }],
};
