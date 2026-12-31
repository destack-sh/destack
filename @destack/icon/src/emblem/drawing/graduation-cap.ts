import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `graduation-cap`. */
export const graduationCapEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 51.4, y: 48.3 },
    parts: [
        {
            name: "cap",
            kind: "body",
            fill: "hue",
            path: "M23 44V72Q50 93 77 72V44Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "board",
            kind: "body",
            fill: "paper",
            path: "M46 13Q50 11 54 13L98 34Q102 37 98 40L54 61Q50 63 46 61L2 40Q-2 37 2 34Z",
        },
        { name: "cord", kind: "line", path: "M50 37L88 47V66", width: 5 },
        {
            name: "tassel",
            kind: "body",
            fill: "hue",
            path: "M84 64L92 64Q95 64 95 67L95 84Q95 87 92 87L84 87Q81 87 81 84L81 67Q81 64 84 64Z",
        },
    ],
    gesture: [{ turn: 9, pivot: { x: 50, y: 60 }, shift: { x: 0, y: -9 } }],
};
