import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `cash-register`. */
export const cashRegisterEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51, y: 51.9 },
    parts: [
        { name: "neck", kind: "rod", path: "M66 22V38", width: 8 },
        {
            name: "sign",
            kind: "body",
            fill: "hue",
            path: "M50 5L82 5Q86 5 86 9L86 22Q86 26 82 26L50 26Q46 26 46 22L46 9Q46 5 50 5Z",
        },
        { name: "sign", kind: "line", path: "M57 15.500H75", width: 5.4 },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M25 35H75Q80 35 81 40L90 72H10L19 40Q20 35 25 35Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "keys",
            kind: "mark",
            path: "M28 47a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM41 47a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM54 47a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM26 60a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM40 60a4 4 0 1 1 8 0a4 4 0 1 1 -8 0ZM54 60a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z",
        },
        {
            name: "drawer",
            kind: "body",
            fill: "hue",
            path: "M9 70L91 70Q96 70 96 75L96 87Q96 92 91 92L9 92Q4 92 4 87L4 75Q4 70 9 70Z",
        },
        { name: "drawer", kind: "line", path: "M41 81H59", width: 6 },
    ],
    gesture: [
        { parts: ["drawer"], shift: { x: 0, y: 9 } },
        { parts: ["sign", "neck"], shift: { x: 0, y: -4 } },
    ],
};
