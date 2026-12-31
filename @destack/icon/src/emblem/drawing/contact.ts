import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `contact`. */
export const contactEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 51.7, y: 52.4 },
    parts: [
        {
            name: "tab0",
            kind: "body",
            fill: "paper",
            path: "M70 29L84 28.6Q88 28.6 88 32.6V40.4Q88 44.4 84 44.4L70 44.8Z",
        },
        {
            name: "tab1",
            kind: "body",
            fill: "hue",
            path: "M70 51L84.6 50.6Q88.6 50.6 88.6 54.6V62.4Q88.6 66.4 84.6 66.4L70 66.8Z",
        },
        {
            name: "book",
            kind: "body",
            fill: "paper",
            path: "M24.6 19L70.4 17.8Q76.8 17.8 77 24.2L78.4 80Q78.4 86.4 72 86.6L26.4 87.8Q20 87.8 19.8 81.4L18.4 25.4Q18.4 19.2 24.6 19Z",
            light: { x: 13, y: 0 },
        },
        {
            name: "friend",
            kind: "body",
            fill: "hue",
            path: "M26 76C26 62 35 58 47.500 58S69 62 69 75.500Z",
            isFlat: true,
        },
        {
            name: "friend",
            kind: "body",
            fill: "paper",
            path: "M29.5 43a18 18 0 1 1 36 0a18 18 0 1 1 -36 0Z",
            isFlat: true,
        },
        { name: "hair", kind: "mark", path: "M29 43Q29 24 48 24T66 43Q58 40 54 33Q44 41 29 43Z" },
        { name: "face", kind: "mark", path: "M38.7 47a2.8 2.8 0 1 1 5.6 0a2.8 2.8 0 1 1 -5.6 0Z" },
        { name: "face", kind: "mark", path: "M51.2 47a2.8 2.8 0 1 1 5.6 0a2.8 2.8 0 1 1 -5.6 0Z" },
        { name: "face", kind: "line", path: "M43 53.500Q48 57 52.500 53.500", width: 3.6 },
    ],
    gesture: [{ parts: ["book", "friend", "hair", "face"], turn: -9, pivot: { x: 76, y: 88 } }],
};
