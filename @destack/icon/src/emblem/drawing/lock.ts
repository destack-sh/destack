import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `lock`. */
export const lockEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 51 },
    parts: [
        {
            name: "shackle",
            kind: "rod",
            path: "M31.2 47.5V31.5C31.2 6.6 68.9 6.6 68.9 31V47.5",
            width: 10,
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M17.9 62a32.2 32.2 0 1 1 64.4 0a32.2 32.2 0 1 1 -64.4 0Z",
            light: { x: 13, y: 6 },
        },
        {
            name: "key",
            kind: "mark",
            path: "M40.4 57.2a9.7 9.7 0 1 1 14.5 8.3L57.4 78.8H42.7L45 65.5Q40.4 62.5 40.4 57.2Z",
        },
    ],
    gesture: [{ parts: ["shackle"], shift: { x: 0, y: -9 } }],
};
