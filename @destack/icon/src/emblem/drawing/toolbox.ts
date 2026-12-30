import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `toolbox`. */
export const toolboxEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 52.7 },
    parts: [
        { name: "handle", kind: "rod", path: "M33 32V13H67V32", width: 9 },
        { name: "lid", kind: "body", fill: "hue", path: "M22 26H78L95 50H5Z" },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M10 46L90 46Q95 46 95 51L95 87Q95 92 90 92L10 92Q5 92 5 87L5 51Q5 46 10 46Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "clasp",
            kind: "body",
            fill: "hue",
            path: "M44 39L56 39Q59 39 59 42L59 58Q59 61 56 61L44 61Q41 61 41 58L41 42Q41 39 44 39Z",
        },
    ],
    gesture: [
        { parts: ["lid", "handle"], turn: -7, pivot: { x: 8, y: 48 }, shift: { x: 0, y: -3 } },
    ],
};
