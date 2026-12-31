import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `moon`. */
export const moonEmblem: EmblemDrawing = {
    turn: -10,
    center: { x: 48, y: 51 },
    parts: [
        {
            name: "moon",
            kind: "body",
            fill: "hue",
            path: "M56 5A46 46 0 1 0 95 68A37 37 0 1 1 56 5Z",
            light: { x: 0, y: 19 },
        },
        {
            name: "crater",
            kind: "body",
            fill: "paper",
            path: "M14 49a5 5 0 1 1 10 0a5 5 0 1 1 -10 0ZM31 75a7 7 0 1 1 14 0a7 7 0 1 1 -14 0Z",
            isFlat: true,
        },
        {
            name: "star",
            kind: "body",
            fill: "paper",
            path: "M74 19L78.5 30L90 34.5L78.5 39L74 50L69.5 39L58 34.5L69.5 30Z",
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 52, y: 51 } }],
};
