import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `receipt`. */
export const receiptEmblem: EmblemDrawing = {
    turn: 5,
    center: { x: 48.5, y: 49.5 },
    parts: [
        { name: "curl", kind: "body", fill: "hue", path: "M23 73H72Q73 95 59 95H16Q27 91 23 73Z" },
        {
            name: "paper",
            kind: "body",
            fill: "paper",
            path: "M23 9L31 4L39 9L47 4L55 9L63 4L71 9L79 4V74Q79 95 62 95Q71 91 69 76H23Z",
            light: { x: 13, y: 0 },
        },
        {
            name: "text",
            kind: "line",
            path: "M34 24H45M34 37H49M34 50H43M61 24H66M61 37H66M61 50H66",
            width: 5.4,
        },
        { name: "total", kind: "line", path: "M34 64H64", width: 8 },
    ],
    gesture: [{ shift: { x: 0, y: 9 } }],
};
