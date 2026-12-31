import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `scroll-text`. */
export const scrollTextEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 49.6, y: 49.7 },
    parts: [
        {
            name: "sheet",
            kind: "body",
            fill: "paper",
            path: "M22 20H78V80H22Z",
            light: { x: 13, y: 0 },
        },
        { name: "text", kind: "line", path: "M34 39H65M34 51H52", width: 5.6 },
        {
            name: "roll",
            kind: "body",
            fill: "hue",
            path: "M19 7L81 7Q90 7 90 16L90 17Q90 26 81 26L19 26Q10 26 10 17L10 16Q10 7 19 7Z",
        },
        {
            name: "roll",
            kind: "body",
            fill: "hue",
            path: "M19 74L81 74Q90 74 90 83L90 84Q90 93 81 93L19 93Q10 93 10 84L10 83Q10 74 19 74Z",
        },
        {
            name: "seal",
            kind: "body",
            fill: "paper",
            path: "M56 66L52 90L62 84L70 92L73 66Z",
            isFlat: true,
        },
        {
            name: "seal",
            kind: "body",
            fill: "hue",
            path: "M51 61a13 13 0 1 1 26 0a13 13 0 1 1 -26 0Z",
        },
        {
            name: "seal",
            kind: "mark",
            path: "M64 54L66 58.3L70.7 58.8L67.2 62L68.1 66.7L64 64.4L59.9 66.7L60.8 62L57.3 58.8L62 58.3Z",
        },
    ],
    gesture: [{ feel: "swing", parts: ["seal"], turn: 20, pivot: { x: 64, y: 58 } }],
};
