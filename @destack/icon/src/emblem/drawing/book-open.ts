import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `book-open`. */
export const bookOpenEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 50.2, y: 50.3 },
    parts: [
        {
            name: "cover",
            kind: "body",
            fill: "hue",
            path: "M5 32H95V86H60Q50 86 50 91Q50 86 40 86H5Z",
        },
        { name: "left", kind: "body", fill: "paper", path: "M11 24Q35 16 50 29V84Q35 73 11 79Z" },
        {
            name: "right",
            kind: "body",
            fill: "paper",
            path: "M89 24Q65 16 50 29V84Q65 73 89 79Z",
            light: { x: 10, y: 0 },
        },
        { name: "page", kind: "body", fill: "paper", path: "M50 29Q53 12 74 7V58Q55 64 50 84Z" },
        { name: "text", kind: "line", path: "M20 38Q30 35 40 40M20 52Q30 49 40 54", width: 5.4 },
    ],
    gesture: [{ parts: ["page"], turn: -20, pivot: { x: 50, y: 84 } }],
};
