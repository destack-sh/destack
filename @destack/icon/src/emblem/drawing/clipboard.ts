import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `clipboard`. */
export const clipboardEmblem: EmblemDrawing = {
    turn: 5,
    center: { x: 48.4, y: 52.3 },
    parts: [
        {
            name: "board",
            kind: "body",
            fill: "hue",
            path: "M22 14L76 14Q84 14 84 22L84 88Q84 96 76 96L22 96Q14 96 14 88L14 22Q14 14 22 14Z",
        },
        {
            name: "sheet",
            kind: "body",
            fill: "paper",
            path: "M26 26L72 26Q75 26 75 29L75 84Q75 87 72 87L26 87Q23 87 23 84L23 29Q23 26 26 26Z",
            light: { x: 12, y: 0 },
            isFlat: true,
        },
        { name: "ticks", kind: "line", path: "M31 42L36 47L44 37M31 60L36 65L44 55", width: 6 },
        { name: "text", kind: "line", path: "M53 43H66M53 61H66M53 77H66", width: 5.4 },
        { name: "ticks", kind: "line", path: "M33 77H41", width: 5.4 },
        { name: "clip", kind: "body", fill: "paper", path: "M31 27V15H40Q41 4 49 4T58 15H67V27Z" },
        { name: "clip", kind: "mark", path: "M45.4 14a3.6 3.6 0 1 1 7.2 0a3.6 3.6 0 1 1 -7.2 0Z" },
    ],
    gesture: [{ parts: ["sheet", "ticks", "text"], turn: 7, pivot: { x: 49, y: 15 } }],
};
