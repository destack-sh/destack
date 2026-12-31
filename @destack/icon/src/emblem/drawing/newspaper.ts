import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `newspaper`. */
export const newspaperEmblem: EmblemDrawing = {
    turn: -6,
    center: { x: 49.3, y: 50.9 },
    parts: [
        { name: "back", kind: "body", fill: "hue", path: "M72 28H92V82Q92 92 82 92H66Z" },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M14 9H72Q77 9 77 14V82Q77 92 87 92H20Q9 92 9 82V14Q9 9 14 9Z",
            light: { x: 17, y: 0 },
        },
        { name: "title", kind: "line", path: "M21 23H65", width: 10 },
        {
            name: "planet",
            kind: "body",
            fill: "hue",
            path: "M30 51a13 13 0 1 1 26 0a13 13 0 1 1 -26 0Z",
            isFlat: true,
        },
        {
            name: "ring",
            kind: "line",
            path: "M30.6 50.4C15.7 61.4 27.4 64.7 43 55.5S71.6 36.7 55 45.1",
            width: 5,
        },
        { name: "text", kind: "line", path: "M22 77H64", width: 5.4 },
    ],
    gesture: [
        { parts: ["front", "title", "planet", "ring", "text"], turn: -8, pivot: { x: 70, y: 92 } },
    ],
};
