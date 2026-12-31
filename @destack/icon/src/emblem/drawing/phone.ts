import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `phone`. */
export const phoneEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 52.5 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M29 44H71Q75 60 88 76Q91 80 91 85V88Q91 93 86 93H14Q9 93 9 88V85Q9 80 12 76Q25 60 29 44Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "dial",
            kind: "body",
            fill: "hue",
            path: "M33.5 68a16.5 16.5 0 1 1 33 0a16.5 16.5 0 1 1 -33 0Z",
            isFlat: true,
        },
        {
            name: "dial",
            kind: "mark",
            path: "M47.3 59a2.7 2.7 0 1 1 5.4 0a2.7 2.7 0 1 1 -5.4 0ZM55.8 65a2.7 2.7 0 1 1 5.4 0a2.7 2.7 0 1 1 -5.4 0ZM52.8 75a2.7 2.7 0 1 1 5.4 0a2.7 2.7 0 1 1 -5.4 0ZM41.8 75a2.7 2.7 0 1 1 5.4 0a2.7 2.7 0 1 1 -5.4 0ZM38.8 65a2.7 2.7 0 1 1 5.4 0a2.7 2.7 0 1 1 -5.4 0Z",
        },
        {
            name: "handset",
            kind: "body",
            fill: "hue",
            path: "M6 40Q3 12 50 12T94 40Q94 47 87 47H75Q69 47 69 41V37Q50 32 31 37V41Q31 47 25 47H13Q6 47 6 40Z",
        },
    ],
    gesture: [{ parts: ["handset"], turn: -9, pivot: { x: 50, y: 40 }, shift: { x: 0, y: -8 } }],
};
