import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `terminal`. */
export const terminalEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.7, y: 49.9 },
    parts: [
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M31 82L69 82Q72 82 72 85L72 91Q72 94 69 94L31 94Q28 94 28 91L28 85Q28 82 31 82Z",
        },
        {
            name: "case",
            kind: "body",
            fill: "paper",
            path: "M16 9L84 9Q94 9 94 19L94 73Q94 83 84 83L16 83Q6 83 6 73L6 19Q6 9 16 9Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "screen",
            kind: "mark",
            path: "M22 19L72 19Q78 19 78 25L78 66Q78 72 72 72L22 72Q16 72 16 66L16 25Q16 19 22 19Z",
        },
        {
            name: "prompt",
            kind: "body",
            fill: "paper",
            path: "M25 33L31 28L47 45L31 62L25 57L36 45Z",
            isFlat: true,
        },
        {
            name: "cursor",
            kind: "body",
            fill: "hue",
            path: "M51 53L68 53Q69 53 69 54L69 62Q69 63 68 63L51 63Q50 63 50 62L50 54Q50 53 51 53Z",
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["cursor"], shift: { x: 5, y: 0 } }],
};
