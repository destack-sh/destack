import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `image`. */
export const imageEmblem: EmblemDrawing = {
    turn: 6,
    center: { x: 49.6, y: 49.7 },
    parts: [
        {
            name: "frame",
            kind: "body",
            fill: "hue",
            path: "M13 12L87 12Q92 12 92 17L92 83Q92 88 87 88L13 88Q8 88 8 83L8 17Q8 12 13 12Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "picture",
            kind: "body",
            fill: "paper",
            path: "M23 25L77 25Q79 25 79 27L79 73Q79 75 77 75L23 75Q21 75 21 73L21 27Q21 25 23 25Z",
            isFlat: true,
        },
        { name: "picture", kind: "mark", path: "M22 74V64L39 45L52 60L61 51L78 68V74Z" },
        {
            name: "sun",
            kind: "body",
            fill: "hue",
            path: "M56 38a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "swing", turn: 9, pivot: { x: 50, y: 6 } }],
};
