import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `soccer-ball`. */
export const soccerBallEmblem: EmblemDrawing = {
    turn: 12,
    center: { x: 49.6, y: 49.7 },
    parts: [
        {
            name: "ball",
            kind: "body",
            fill: "paper",
            path: "M6 50a44 44 0 1 1 88 0a44 44 0 1 1 -88 0Z",
            light: { x: 16, y: 9 },
        },
        {
            name: "patch",
            kind: "mark",
            path: "M50 35L64.3 45.4L58.8 62.1L41.2 62.1L35.7 45.4ZM34.9 9.8L42.4 18.9L57.6 18.9L65.1 9.8ZM83.6 23.2L77.2 33.2L81.9 47.6L93 52ZM85.9 73.7L74.4 70.7L62.1 79.6L61.4 91.5ZM38.6 91.5L37.9 79.6L25.6 70.7L14.1 73.7ZM7 52L18.1 47.6L22.8 33.2L16.4 23.2Z",
        },
        {
            name: "seam",
            kind: "line",
            path: "M50 35L50 18M64.3 45.4L80.4 40.1M58.8 62.1L68.8 75.9M41.2 62.1L31.2 75.9M35.7 45.4L19.6 40.1",
            width: 4.6,
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 50 } }],
};
