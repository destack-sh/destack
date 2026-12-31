import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `key`. */
export const keyEmblem: EmblemDrawing = {
    turn: 42,
    center: { x: 51.7, y: 44.7 },
    parts: [
        {
            name: "blade",
            kind: "body",
            fill: "paper",
            path: "M43 40H57V68H72V79H57V85H67V96H43Z",
            light: { x: 8, y: 0 },
        },
        {
            name: "bow",
            kind: "body",
            fill: "hue",
            path: "M25 22a25 25 0 1 1 50 0a25 25 0 1 1 -50 0ZM42 17a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z",
            light: { x: 12, y: 0 },
        },
    ],
    gesture: [{ turn: 34, pivot: { x: 50, y: 50 } }],
};
