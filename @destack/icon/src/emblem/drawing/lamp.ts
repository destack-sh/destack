import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `lamp`. */
export const lampEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 49.9 },
    parts: [
        { name: "stem", kind: "rod", path: "M50 50V86", width: 9 },
        { name: "cord", kind: "line", path: "M68 54V70", width: 4.6 },
        { name: "cord", kind: "mark", path: "M63.5 73a4.5 4.5 0 1 1 9 0a4.5 4.5 0 1 1 -9 0Z" },
        {
            name: "shade",
            kind: "body",
            fill: "paper",
            path: "M33 9H67Q71 9 73 13L90 50Q92 56 86 56H14Q8 56 10 50L27 13Q29 9 33 9Z",
            light: { x: 13, y: 0 },
        },
        { name: "foot", kind: "body", fill: "hue", path: "M24 94Q26 81 40 81H60Q74 81 76 94Z" },
    ],
    gesture: [{ feel: "swing", parts: ["shade"], turn: 8, pivot: { x: 50, y: 56 } }],
};
