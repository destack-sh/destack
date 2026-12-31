import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `camera`. */
export const cameraEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 49.5, y: 51 },
    parts: [
        {
            name: "button",
            kind: "body",
            fill: "hue",
            path: "M17 16L29 16Q32 16 32 19L32 27Q32 30 29 30L17 30Q14 30 14 27L14 19Q14 16 17 16Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M14 25H33L40 13H62L69 25H86Q94 25 94 33V78Q94 86 86 86H14Q6 86 6 78V33Q6 25 14 25Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "lens",
            kind: "body",
            fill: "hue",
            path: "M29 55a22 22 0 1 1 44 0a22 22 0 1 1 -44 0Z",
        },
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M39.5 55a11.5 11.5 0 1 1 23 0a11.5 11.5 0 1 1 -23 0Z",
            isFlat: true,
        },
        { name: "glass", kind: "mark", path: "M46 55a5 5 0 1 1 10 0a5 5 0 1 1 -10 0Z" },
        { name: "flash", kind: "mark", path: "M78 38a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
    ],
    gesture: [{ parts: ["button"], shift: { x: 0, y: 7 } }],
};
