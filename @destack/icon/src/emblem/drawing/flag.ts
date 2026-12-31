import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `flag`. */
export const flagEmblem: EmblemDrawing = {
    turn: 5,
    center: { x: 51, y: 50 },
    parts: [
        {
            name: "cloth",
            kind: "body",
            fill: "hue",
            path: "M24 16C38 7 48 26 64 19Q76 14 87 17Q83 28 82 37Q84 48 88 58C72 52 66 66 50 61Q36 55 24 61Z",
            light: { x: 14, y: 0 },
        },
        { name: "pole", kind: "rod", path: "M22 12V93", width: 11 },
    ],
    gesture: [{ feel: "swing", turn: 9, pivot: { x: 22, y: 93 } }],
};
