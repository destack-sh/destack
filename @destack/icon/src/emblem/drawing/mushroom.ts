import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `mushroom`. */
export const mushroomEmblem: EmblemDrawing = {
    turn: 6,
    center: { x: 49.3, y: 49 },
    parts: [
        {
            name: "stem",
            kind: "body",
            fill: "paper",
            path: "M37 54H63Q60 72 68 85Q70 95 58 95H42Q30 95 32 85Q40 72 37 54Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "cap",
            kind: "body",
            fill: "hue",
            path: "M5 54Q7 7 50 7T95 54Q95 64 84 64H16Q5 64 5 54Z",
            light: { x: 19, y: 0 },
        },
        {
            name: "spots",
            kind: "body",
            fill: "paper",
            path: "M25 36a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
            isFlat: true,
        },
        {
            name: "spots",
            kind: "body",
            fill: "paper",
            path: "M52.5 26a6.5 6.5 0 1 1 13 0a6.5 6.5 0 1 1 -13 0Z",
            isFlat: true,
        },
        {
            name: "spots",
            kind: "body",
            fill: "paper",
            path: "M59 49a7 7 0 1 1 14 0a7 7 0 1 1 -14 0Z",
            isFlat: true,
        },
    ],
    gesture: [
        { parts: ["cap", "spots"], turn: -9, pivot: { x: 50, y: 64 }, shift: { x: 0, y: -3 } },
    ],
};
