import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `heart`. */
export const heartEmblem: EmblemDrawing = {
    turn: -7,
    center: { x: 49.1, y: 45.2 },
    parts: [
        {
            name: "heart",
            kind: "body",
            fill: "hue",
            path: "M50.0 90.0C42.2 85.7 6.5 65.7 6.5 36.1C6.5 17.8 18.7 8.2 31.7 8.2C41.3 8.2 47.4 14.3 50.0 22.2C52.6 14.3 58.7 8.2 68.3 8.2C81.3 8.2 93.5 17.8 93.5 36.1C93.5 65.7 57.8 85.7 50.0 90.0Z",
            light: { x: 10, y: 6 },
        },
        {
            name: "shine",
            kind: "body",
            fill: "paper",
            path: "M19.6 39.6C17.8 27.4 23.9 19.6 34.3 18.7C38.7 18.7 38.7 24.8 34.3 25.6C29.1 26.5 26.5 30.9 26.5 38.7C26.5 43.9 20.4 44.8 19.6 39.6Z",
            isFlat: true,
        },
    ],
    gesture: [{ turn: 8, pivot: { x: 50, y: 90 }, shift: { x: 0, y: -7 } }],
};
