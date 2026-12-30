import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `timer`. */
export const timerEmblem: EmblemDrawing = {
    turn: 10,
    center: { x: 51.3, y: 46.7 },
    parts: [
        { name: "crown", kind: "rod", path: "M50 12V26", width: 8 },
        {
            name: "crown",
            kind: "body",
            fill: "hue",
            path: "M41 2L59 2Q62 2 62 5L62 11Q62 14 59 14L41 14Q38 14 38 11L38 5Q38 2 41 2Z",
        },
        {
            name: "button",
            kind: "body",
            fill: "hue",
            path: "M78.4 18.9L84.1 24.6Q86.2 26.7 84.1 28.8L79.8 33.1Q77.7 35.2 75.6 33.1L69.9 27.4Q67.8 25.3 69.9 23.2L74.2 18.9Q76.3 16.8 78.4 18.9Z",
        },
        {
            name: "face",
            kind: "body",
            fill: "paper",
            path: "M17 57a33 33 0 1 1 66 0a33 33 0 1 1 -66 0Z",
            light: { x: 10, y: 4 },
        },
        {
            name: "wedge",
            kind: "body",
            fill: "hue",
            path: "M50 57V33A24 24 0 0 1 70.8 69Z",
            isFlat: true,
        },
    ],
    gesture: [
        { parts: ["wedge"], turn: 70, pivot: { x: 50, y: 57 } },
        { parts: ["crown"], shift: { x: 0, y: 5 } },
    ],
};
