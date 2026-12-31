import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `users`. */
export const usersEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "back",
            kind: "body",
            fill: "paper",
            path: "M44 82Q44 48 66 48T92 74V78Q92 82 88 82Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "back",
            kind: "body",
            fill: "paper",
            path: "M52 30a15 15 0 1 1 30 0a15 15 0 1 1 -30 0Z",
            light: { x: 7, y: 4 },
        },
        {
            name: "front",
            kind: "body",
            fill: "hue",
            path: "M8 90Q8 57 37 57T66 90Q66 94 62 94H12Q8 94 8 90Z",
            light: { x: 13, y: 0 },
        },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M19 38a18 18 0 1 1 36 0a18 18 0 1 1 -36 0Z",
            light: { x: 7, y: 5 },
        },
        {
            name: "front",
            kind: "mark",
            path: "M19 37a18 18 0 0 1 36 0Q47 34.6 44 27Q35 35.4 19 37Z",
        },
        {
            name: "front",
            kind: "mark",
            path: "M27.4 39.4a2.8 2.8 0 1 1 5.6 0a2.8 2.8 0 1 1 -5.6 0ZM40 39.4a2.8 2.8 0 1 1 5.6 0a2.8 2.8 0 1 1 -5.6 0Z",
        },
        { name: "front", kind: "line", path: "M31 46.4Q36.5 50.6 42 46.4", width: 4.6 },
    ],
    gesture: [
        { parts: ["front"], shift: { x: 0, y: -7 } },
        { parts: ["back"], shift: { x: 0, y: -3 } },
    ],
};
