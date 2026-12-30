import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `trophy`. */
export const trophyEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 48.6, y: 47.8 },
    parts: [
        { name: "ears", kind: "rod", path: "M26 22H12Q9 47 32 50M74 22H88Q91 47 68 50", width: 8 },
        { name: "stem", kind: "body", fill: "paper", path: "M43 60H57L60 80H40Z" },
        {
            name: "cup",
            kind: "body",
            fill: "paper",
            path: "M23 8H77V32Q77 65 50 65T23 32Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "star",
            kind: "body",
            fill: "hue",
            path: "M49 19L53.2 28.2L63.3 29.4L55.8 36.2L57.8 46.1L49 41.2L40.2 46.1L42.2 36.2L34.7 29.4L44.8 28.2Z",
            isFlat: true,
        },
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M30 78L70 78Q74 78 74 82L74 90Q74 94 70 94L30 94Q26 94 26 90L26 82Q26 78 30 78Z",
        },
    ],
    gesture: [{ turn: 7, pivot: { x: 50, y: 94 }, shift: { x: 0, y: -8 } }],
};
