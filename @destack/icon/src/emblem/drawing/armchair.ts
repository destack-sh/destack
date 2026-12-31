import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `armchair`. */
export const armchairEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 52.8 },
    parts: [
        { name: "feet", kind: "rod", path: "M20 86V95M80 86V95", width: 9 },
        {
            name: "back",
            kind: "body",
            fill: "hue",
            path: "M21 62V24Q21 5 50 5T79 24V62Z",
            light: { x: 13, y: 0 },
        },
        { name: "back", kind: "line", path: "M39 20V44M59 20V44", width: 5 },
        {
            name: "front",
            kind: "body",
            fill: "hue",
            path: "M21 62L79 62Q82 62 82 65L82 85Q82 88 79 88L21 88Q18 88 18 85L18 65Q18 62 21 62Z",
        },
        {
            name: "seat",
            kind: "body",
            fill: "paper",
            path: "M30 49L70 49Q79 49 79 58L79 60Q79 69 70 69L30 69Q21 69 21 60L21 58Q21 49 30 49Z",
        },
        {
            name: "arms",
            kind: "body",
            fill: "hue",
            path: "M13 41L15 41Q26 41 26 52L26 78Q26 89 15 89L13 89Q2 89 2 78L2 52Q2 41 13 41Z",
        },
        {
            name: "arms",
            kind: "body",
            fill: "hue",
            path: "M85 41L87 41Q98 41 98 52L98 78Q98 89 87 89L85 89Q74 89 74 78L74 52Q74 41 85 41Z",
            light: { x: 7, y: 0 },
        },
    ],
    gesture: [{ parts: ["seat"], shift: { x: 0, y: -6 } }],
};
