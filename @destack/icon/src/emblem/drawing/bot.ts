import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bot`. */
export const botEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 49.9, y: 50.4 },
    parts: [
        { name: "body", kind: "rod", path: "M50 16V30", width: 8 },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M43.6 13a6.4 6.4 0 1 1 12.8 0a6.4 6.4 0 1 1 -12.8 0Z",
        },
        { name: "body", kind: "body", fill: "hue", path: "M7 48H20V67H7ZM80 48H93V67H80Z" },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M25 28H75Q86 28 86 39V75Q86 86 75 86H25Q14 86 14 75V39Q14 28 25 28Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "body",
            kind: "mark",
            path: "M29.200000000000003 53a6.4 6.4 0 1 1 12.8 0a6.4 6.4 0 1 1 -12.8 0Z",
        },
        {
            name: "body",
            kind: "mark",
            path: "M58.00000000000001 53a6.4 6.4 0 1 1 12.8 0a6.4 6.4 0 1 1 -12.8 0Z",
        },
        { name: "body", kind: "line", path: "M39 70Q50 76 61 70", width: 5 },
    ],
    gesture: [{ turn: 9, pivot: { x: 50, y: 90 }, shift: { x: 0, y: -6 } }],
};
