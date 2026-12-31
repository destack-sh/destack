import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `washing-machine`. */
export const washingMachineEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.5 },
    parts: [
        {
            name: "case",
            kind: "body",
            fill: "paper",
            path: "M17 5L83 5Q90 5 90 12L90 88Q90 95 83 95L17 95Q10 95 10 88L10 12Q10 5 17 5Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "panel",
            kind: "body",
            fill: "hue",
            path: "M17 5H83Q90 5 90 12V28H10V12Q10 5 17 5Z",
            isFlat: true,
        },
        {
            name: "panel",
            kind: "mark",
            path: "M20 16.5a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM34 16.5a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z",
        },
        { name: "panel", kind: "line", path: "M58 16.500H76", width: 5.4 },
        {
            name: "door",
            kind: "body",
            fill: "hue",
            path: "M23 61a25 25 0 1 1 50 0a25 25 0 1 1 -50 0Z",
            isFlat: true,
        },
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M33 61a15 15 0 1 1 30 0a15 15 0 1 1 -30 0Z",
            isFlat: true,
        },
        { name: "wash", kind: "mark", path: "M34 63Q41 56 48 63T62 63Q60 75 48 75T34 63Z" },
    ],
    gesture: [{ feel: "roll", parts: ["wash"], turn: 360, pivot: { x: 48, y: 61 } }],
};
