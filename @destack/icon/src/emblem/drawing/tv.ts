import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tv`. */
export const tvEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.7, y: 51.3 },
    parts: [
        { name: "antenna", kind: "rod", path: "M50 30L30 4M50 30L70 4", width: 8 },
        { name: "feet", kind: "rod", path: "M25 88L21 96M75 88L79 96", width: 8 },
        {
            name: "case",
            kind: "body",
            fill: "hue",
            path: "M14 27L86 27Q96 27 96 37L96 78Q96 88 86 88L14 88Q4 88 4 78L4 37Q4 27 14 27Z",
            light: { x: 19, y: 0 },
        },
        {
            name: "screen",
            kind: "body",
            fill: "paper",
            path: "M23 37L57 37Q66 37 66 46L66 69Q66 78 57 78L23 78Q14 78 14 69L14 46Q14 37 23 37Z",
            isFlat: true,
        },
        { name: "shine", kind: "line", path: "M24 54Q25 47 32 46", width: 5 },
        {
            name: "knobs",
            kind: "mark",
            path: "M74 47a5 5 0 1 1 10 0a5 5 0 1 1 -10 0ZM74 63a5 5 0 1 1 10 0a5 5 0 1 1 -10 0Z",
        },
    ],
    gesture: [{ shift: { x: 0, y: -6 } }],
};
