import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `messages-square`. */
export const messagesSquareEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.9 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M44 15H80Q90 15 90 25V45Q90 55 80 55H79L81 68L66 55H44Q34 55 34 45V25Q34 15 44 15Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M20 36H58Q68 36 68 46V66Q68 76 58 76H41L24 91L26 76H20Q10 76 10 66V46Q10 36 20 36Z",
            light: { x: 13, y: 0 },
        },
        { name: "body", kind: "mark", path: "M21 56.4a4.4 4.4 0 1 1 8.8 0a4.4 4.4 0 1 1 -8.8 0Z" },
        {
            name: "body",
            kind: "mark",
            path: "M34.6 56.4a4.4 4.4 0 1 1 8.8 0a4.4 4.4 0 1 1 -8.8 0Z",
        },
        {
            name: "body",
            kind: "mark",
            path: "M48.2 56.4a4.4 4.4 0 1 1 8.8 0a4.4 4.4 0 1 1 -8.8 0Z",
        },
    ],
    gesture: [{ shift: { x: 0, y: -8 } }],
};
