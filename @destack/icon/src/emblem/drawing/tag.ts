import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tag`. */
export const tagEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "tag",
            kind: "body",
            fill: "hue",
            path: "M12 24Q12 12 24 12H45Q50 12 54 16L91 53Q96 58 91 63L63 91Q58 96 53 91L16 54Q12 50 12 45Z",
            light: { x: 5, y: 7 },
        },
        {
            name: "hole",
            kind: "body",
            fill: "paper",
            path: "M25 33a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
            isFlat: true,
        },
        { name: "text", kind: "line", path: "M48 66L66 48M61 76L74 63", width: 4.6 },
    ],
    gesture: [{ feel: "swing", turn: 14, pivot: { x: 33, y: 33 } }],
};
