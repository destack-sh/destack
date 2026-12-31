import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `file-text`. */
export const fileTextEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "page",
            kind: "body",
            fill: "paper",
            path: "M27 9H61L82 30V83Q82 91 74 91H27Q19 91 19 83V17Q19 9 27 9Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "page",
            kind: "body",
            fill: "hue",
            path: "M61 9L82 30H67Q61 30 61 24Z",
            isFlat: true,
        },
        { name: "title", kind: "line", path: "M32 30H48", width: 8 },
        { name: "text", kind: "line", path: "M32 48H64M32 61H64M32 74H52", width: 5.4 },
    ],
    gesture: [{ shift: { x: 0, y: -8 } }],
};
