import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `house`. */
export const houseEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.7, y: 51.4 },
    parts: [
        {
            name: "house",
            kind: "body",
            fill: "paper",
            path: "M64.4 15.1L80.8 14.2L81.5 45.1L64.9 33.4Z",
        },
        {
            name: "house",
            kind: "body",
            fill: "paper",
            path: "M21.1 48.6L51.1 21.7L78.7 46.3L81.5 88.8L19.5 90.5Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "house",
            kind: "mark",
            path: "M38.2 90V70.1C38.2 56.3 59.9 55.8 60.2 69.7L60.6 89.5Z",
        },
        {
            name: "roof",
            kind: "body",
            fill: "hue",
            path: "M47.1 11.6Q51.1 8.3 55 11.9L96 47.4Q99.5 51.4 95.3 54.4L87.8 59.6Q85 61.2 82.4 59.1L51.5 32.2L21.1 61.5Q18.3 63.8 15.2 61.7L6.1 55.8Q2.4 52.6 5.9 48.6Z",
        },
    ],
    gesture: [{ parts: ["roof"], shift: { x: 0, y: -9 } }],
};
