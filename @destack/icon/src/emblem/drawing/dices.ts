import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `dices`. */
export const dicesEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49 },
    parts: [
        { name: "die", kind: "body", fill: "paper", path: "M50 3L92 25L50 47L8 25Z" },
        { name: "die", kind: "body", fill: "hue", path: "M8 25L50 47V96L8 73Z" },
        { name: "die", kind: "body", fill: "shade", path: "M50 47L92 25V73L50 96Z" },
        {
            name: "die",
            kind: "mark",
            path: "M42 25a8 4.500 0 1 0 16 0a8 4.500 0 1 0 -16 0ZM14.4 44a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0ZM24.4 61a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0ZM34.4 77a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0Z",
        },
        {
            name: "die",
            kind: "body",
            fill: "paper",
            path: "M56 72a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z",
            isFlat: true,
        },
        {
            name: "die",
            kind: "body",
            fill: "paper",
            path: "M74 49a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 50 } }],
};
