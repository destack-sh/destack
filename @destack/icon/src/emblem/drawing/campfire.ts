import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `campfire`. */
export const campfireEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 54.9 },
    parts: [
        {
            name: "flame",
            kind: "body",
            fill: "hue",
            path: "M50 3C54 18 77 27 77 52C77 69 65 79 50 79S23 69 23 52C23 41 29 36 32 26Q40 30 41 37C48 28 51 16 50 3Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "flame",
            kind: "body",
            fill: "paper",
            path: "M51 39C53 48 64 52 64 63C64 72 58 77 50 77S37 72 37 64C37 58 41 56 42 51Q46 53 47 56Q51 50 51 39Z",
            isFlat: true,
        },
        {
            name: "log",
            kind: "body",
            fill: "paper",
            path: "M15.1 69.1L87.8 83.2Q94.6 84.5 93.3 91.4L93.1 92.4Q91.8 99.3 84.9 97.9L12.2 83.8Q5.4 82.5 6.7 75.6L6.9 74.6Q8.2 67.7 15.1 69.1Z",
        },
        {
            name: "log",
            kind: "body",
            fill: "paper",
            path: "M12.2 83.2L84.9 69.1Q91.8 67.7 93.1 74.6L93.3 75.6Q94.6 82.5 87.8 83.8L15.1 97.9Q8.2 99.3 6.9 92.4L6.7 91.4Q5.4 84.5 12.2 83.2Z",
        },
    ],
    gesture: [{ feel: "swing", parts: ["flame"], turn: 9, pivot: { x: 50, y: 80 } }],
};
