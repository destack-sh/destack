import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `baby-carriage`. */
export const babyCarriageEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 52.1, y: 52.4 },
    parts: [
        { name: "handle", kind: "rod", path: "M86 48L100 24", width: 9 },
        { name: "hood", kind: "body", fill: "hue", path: "M7 50A43 43 0 0 1 50 7V50Z" },
        { name: "hood", kind: "line", path: "M50 50L21 18", width: 4.6 },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M6 47H92Q90 78 62 78H36Q8 78 6 47Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M17 86a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
        },
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M59 86a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
        },
        {
            name: "wheels",
            kind: "mark",
            path: "M24.4 86a3.6 3.6 0 1 1 7.2 0a3.6 3.6 0 1 1 -7.2 0ZM66.4 86a3.6 3.6 0 1 1 7.2 0a3.6 3.6 0 1 1 -7.2 0Z",
        },
    ],
    gesture: [{ parts: ["hood", "body", "handle"], turn: 7, pivot: { x: 50, y: 84 } }],
};
