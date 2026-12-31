import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `settings`. */
export const settingsEmblem: EmblemDrawing = {
    turn: 8,
    center: { x: 49.5, y: 51.7 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M42.1 21.1L42.4 9.8L57.8 9.8L58 21.1L66.3 24.6L74.5 16.7L85.4 27.6L77.4 35.8L81 44.1L92.3 44.3L92.3 59.7L81 60L77.4 68.3L85.4 76.5L74.5 87.3L66.3 79.4L58 82.9L57.8 94.3L42.4 94.3L42.1 82.9L33.8 79.4L25.6 87.3L14.7 76.5L22.7 68.3L19.1 60L7.8 59.7L7.8 44.3L19.1 44.1L22.7 35.8L14.7 27.6L25.6 16.7L33.8 24.6Z",
            light: { x: 16, y: 9 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M37.4 52a12.7 12.7 0 1 1 25.3 0a12.7 12.7 0 1 1 -25.3 0Z",
        },
    ],
    gesture: [{ feel: "roll", turn: 360, pivot: { x: 50, y: 52 } }],
};
