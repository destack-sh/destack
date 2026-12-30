import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `toy-brick`. */
export const toyBrickEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 57.6 },
    parts: [
        { name: "brick", kind: "body", fill: "paper", path: "M5 44L50 63V95L5 76Z" },
        { name: "brick", kind: "body", fill: "shade", path: "M50 63L95 44V76L50 95Z" },
        { name: "brick", kind: "body", fill: "hue", path: "M50 25L95 44L50 63L5 44Z" },
        { name: "studs", kind: "body", fill: "hue", path: "M39 27V36A11 6 0 0 0 61 36V27Z" },
        {
            name: "studs",
            kind: "body",
            fill: "hue",
            path: "M39 27A11 6 0 0 1 61 27A11 6 0 0 1 39 27Z",
        },
        { name: "studs", kind: "body", fill: "hue", path: "M16 36V45A11 6 0 0 0 38 45V36Z" },
        {
            name: "studs",
            kind: "body",
            fill: "hue",
            path: "M16 36A11 6 0 0 1 38 36A11 6 0 0 1 16 36Z",
        },
        { name: "studs", kind: "body", fill: "hue", path: "M62 36V45A11 6 0 0 0 84 45V36Z" },
        {
            name: "studs",
            kind: "body",
            fill: "hue",
            path: "M62 36A11 6 0 0 1 84 36A11 6 0 0 1 62 36Z",
        },
        { name: "studs", kind: "body", fill: "hue", path: "M39 46V55A11 6 0 0 0 61 55V46Z" },
        {
            name: "studs",
            kind: "body",
            fill: "hue",
            path: "M39 46A11 6 0 0 1 61 46A11 6 0 0 1 39 46Z",
        },
    ],
    gesture: [{ shift: { x: 0, y: -9 } }],
};
