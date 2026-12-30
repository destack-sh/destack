import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `coffee`. */
export const coffeeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 48, y: 55 },
    parts: [
        { name: "saucer", kind: "body", fill: "hue", path: "M-1 80H95Q92 95 74 95H20Q2 95 -1 80Z" },
        { name: "ear", kind: "rod", path: "M74 40H82A12 12 0 0 1 80 64H68", width: 10 },
        {
            name: "cup",
            kind: "body",
            fill: "paper",
            path: "M8 26H80V44Q80 82 54 82H34Q8 82 8 44Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "rim",
            kind: "body",
            fill: "paper",
            path: "M8 26A36 13 0 0 1 80 26A36 13 0 0 1 8 26Z",
        },
        {
            name: "drink",
            kind: "body",
            fill: "hue",
            path: "M19 28A25 7 0 0 1 69 28A25 7 0 0 1 19 28Z",
            isFlat: true,
        },
    ],
    gesture: [
        {
            parts: ["ear", "cup", "rim", "drink"],
            turn: -9,
            pivot: { x: 20, y: 82 },
            shift: { x: 0, y: -4 },
        },
    ],
};
