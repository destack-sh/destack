import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `plane`. */
export const planeEmblem: EmblemDrawing = {
    turn: 45,
    center: { x: 49.3, y: 58.9 },
    parts: [
        { name: "tail", kind: "body", fill: "hue", path: "M46 76L26 91V99L50 93L74 99V91L54 76Z" },
        {
            name: "wings",
            kind: "body",
            fill: "hue",
            path: "M46 32L-2 62V75L46 62H54L102 75V62L54 32Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M50 -4Q60 4 60 20V78Q57 92 50 98Q43 92 40 78V20Q40 4 50 -4Z",
            light: { x: 6, y: 0 },
        },
        { name: "window", kind: "line", path: "M46 14H54", width: 5.4 },
    ],
    gesture: [{ feel: "pass", shift: { x: 0, y: -140 } }],
};
