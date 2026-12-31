import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `pen-tool`. */
export const penToolEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 56.2, y: 43.4 },
    parts: [
        {
            name: "ink",
            kind: "line",
            path: "M8 88C20 72 30 74 26 84S38 94 46 84",
            width: 7,
            isLoose: true,
        },
        {
            name: "barrel",
            kind: "body",
            fill: "hue",
            path: "M72 3Q77 -1 82 4L96 18Q101 23 97 28L78 47L53 22Z",
        },
        {
            name: "nib",
            kind: "body",
            fill: "paper",
            path: "M53 25L75 47Q73 65 34 78Q42 45 53 25Z",
            light: { x: 7, y: 6 },
        },
        { name: "collar", kind: "body", fill: "paper", path: "M50 24L56 17L83 44L76 50Z" },
        { name: "slit", kind: "line", path: "M37 75L52 60", width: 4.6 },
        {
            name: "slit",
            kind: "mark",
            path: "M50.6 55a5.4 5.4 0 1 1 10.8 0a5.4 5.4 0 1 1 -10.8 0Z",
        },
    ],
    gesture: [
        {
            parts: ["barrel", "nib", "collar", "slit"],
            turn: -7,
            pivot: { x: 34, y: 78 },
            shift: { x: -5, y: 3 },
        },
    ],
};
