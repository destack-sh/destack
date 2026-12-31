import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `megaphone`. */
export const megaphoneEmblem: EmblemDrawing = {
    turn: -10,
    center: { x: 52, y: 49.7 },
    parts: [
        {
            name: "grip",
            kind: "body",
            fill: "hue",
            path: "M30 60H46L52 87Q53 93 47 93H41Q37 93 36 89Z",
        },
        { name: "sound", kind: "line", path: "M94 30Q101 46 94 63", width: 6, isDetail: true },
        {
            name: "horn",
            kind: "body",
            fill: "paper",
            path: "M37 33Q61 30 78 11V82Q61 63 37 61Z",
            light: { x: 0, y: 15 },
        },
        { name: "back", kind: "body", fill: "hue", path: "M37 33V61H20Q8 61 8 47T20 33Z" },
        {
            name: "mouth",
            kind: "body",
            fill: "paper",
            path: "M78 9Q87 9 87 46.500T78 84T69 46.500T78 9Z",
        },
    ],
    gesture: [
        { parts: ["grip", "horn", "back", "mouth"], turn: -9, pivot: { x: 24, y: 48 } },
        { parts: ["sound"], shift: { x: 6, y: -2 } },
    ],
};
