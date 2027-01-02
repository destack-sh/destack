import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `scissors`. */
export const scissorsEmblem: EmblemDrawing = {
    turn: 14,
    center: { x: 49, y: 52.1 },
    parts: [
        { name: "blade2", kind: "body", fill: "paper", path: "M64 66L25 5Q16 14 22 28L56 72.5Z" },
        {
            name: "ring2",
            kind: "body",
            fill: "hue",
            path: "M54 80a15 15 0 1 1 30 0a15 15 0 1 1 -30 0ZM62.5 80a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z",
        },
        {
            name: "blade1",
            kind: "body",
            fill: "paper",
            path: "M36 66L75 5Q84 14 78 28L44 72.5Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "ring1",
            kind: "body",
            fill: "hue",
            path: "M16 80a15 15 0 1 1 30 0a15 15 0 1 1 -30 0ZM24.5 80a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z",
        },
        { name: "screw", kind: "mark", path: "M46 55a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
    ],
    gesture: [
        { parts: ["blade1", "ring1"], turn: -12, pivot: { x: 50, y: 55 } },
        { parts: ["blade2", "ring2"], turn: 12, pivot: { x: 50, y: 55 } },
    ],
};
