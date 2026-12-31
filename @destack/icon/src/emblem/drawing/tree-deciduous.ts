import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tree-deciduous`. */
export const treeDeciduousEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 46.5 },
    parts: [
        { name: "trunk", kind: "body", fill: "paper", path: "M43 58H57V84L63 95H37L43 84Z" },
        {
            name: "crown",
            kind: "body",
            fill: "hue",
            path: "M50 3C64 3 73 12 74 21C88 22 97 34 92 46C93 60 80 69 67 65C58 73 42 73 33 65C20 69 7 60 8 46C3 34 12 22 26 21C27 12 36 3 50 3Z",
            light: { x: 16, y: 7 },
        },
        { name: "crown", kind: "line", path: "M34 34Q36 27 43 25M56 48Q63 48 67 42", width: 5.4 },
    ],
    gesture: [{ parts: ["crown"], turn: 6, pivot: { x: 50, y: 90 } }],
};
