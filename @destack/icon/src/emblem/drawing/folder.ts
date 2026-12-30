import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `folder`. */
export const folderEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 48.6, y: 52.8 },
    parts: [
        {
            name: "back",
            kind: "body",
            fill: "hue",
            path: "M9 33Q9 24 18 24H34Q37 24 39 26.4L45 34H80Q89 34 89 43V62H9Z",
        },
        {
            name: "page",
            kind: "body",
            fill: "paper",
            path: "M30 10.5L73.6 15.9Q76.6 16.2 76.3 19.2L71.4 58.9Q71 61.9 68 61.5L24.4 56.1Q21.4 55.8 21.7 52.8L26.6 13.1Q27 10.1 30 10.5Z",
        },
        { name: "page", kind: "line", path: "M36 25L62 28", width: 5.4 },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M7 51H91V80Q91 90 81 90H17Q7 90 7 80Z",
            light: { x: 13, y: 0 },
        },
        { name: "front", kind: "line", path: "M21 76H42", width: 5.6 },
    ],
    gesture: [{ parts: ["page"], turn: -5, pivot: { x: 50, y: 60 }, shift: { x: 0, y: -9 } }],
};
