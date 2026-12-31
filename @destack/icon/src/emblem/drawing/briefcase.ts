import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `briefcase`. */
export const briefcaseEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 49.8, y: 50.9 },
    parts: [
        { name: "handle", kind: "rod", path: "M36 30V20Q36 13 43 13H57Q64 13 64 20V30", width: 8 },
        {
            name: "case",
            kind: "body",
            fill: "paper",
            path: "M17 27L83 27Q92 27 92 36L92 79Q92 88 83 88L17 88Q8 88 8 79L8 36Q8 27 17 27Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "flap",
            kind: "body",
            fill: "hue",
            path: "M17 27H83Q92 27 92 36V48Q72 60 50 60T8 48V36Q8 27 17 27Z",
        },
        {
            name: "clasp",
            kind: "body",
            fill: "paper",
            path: "M45 50L55 50Q59 50 59 54L59 65Q59 69 55 69L45 69Q41 69 41 65L41 54Q41 50 45 50Z",
        },
    ],
    gesture: [{ feel: "swing", turn: 10, pivot: { x: 50, y: 13 } }],
};
