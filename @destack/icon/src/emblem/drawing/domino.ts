import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `domino`. */
export const dominoEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 53.5, y: 59.7 },
    parts: [
        {
            name: "third",
            kind: "body",
            fill: "hue",
            path: "M78.6 32L89.6 32Q92.6 32 92.6 35L92.6 85Q92.6 88 89.6 88L78.6 88Q75.6 88 75.6 85L75.6 35Q75.6 32 78.6 32Z",
        },
        { name: "third", kind: "mark", path: "M81.1 46a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "third", kind: "mark", path: "M81.1 74a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "third", kind: "line", path: "M80 60L88.2 60", width: 3.4, isDetail: true },
        {
            name: "second",
            kind: "body",
            fill: "paper",
            path: "M63.4 30.6L73.7 34.4Q76.6 35.4 75.5 38.2L58.4 85.2Q57.4 88 54.6 87L44.2 83.2Q41.4 82.2 42.5 79.4L59.6 32.4Q60.6 29.6 63.4 30.6Z",
            light: { x: 9, y: 0 },
        },
        { name: "second", kind: "mark", path: "M60.8 45.6a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "second", kind: "mark", path: "M51.2 71.9a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "second", kind: "line", path: "M55.1 57.4L62.8 60.2", width: 3.4, isDetail: true },
        {
            name: "first",
            kind: "body",
            fill: "paper",
            path: "M45.3 36.1L53.7 43.2Q56 45.1 54.1 47.4L21.9 85.7Q20 88 17.7 86.1L9.3 79Q7 77.1 8.9 74.8L41 36.5Q43 34.2 45.3 36.1Z",
            light: { x: 11, y: 0 },
        },
        { name: "first", kind: "mark", path: "M37.5 50.4a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "first", kind: "mark", path: "M19.5 71.8a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        { name: "first", kind: "line", path: "M28.3 58.5L34.6 63.7", width: 3.4, isDetail: true },
    ],
    gesture: [
        { parts: ["third"], turn: -8, pivot: { x: 20, y: 84 } },
        { parts: ["second"], turn: -7, pivot: { x: 45, y: 84 } },
        { parts: ["first"], turn: -6, pivot: { x: 72, y: 84 } },
    ],
};
