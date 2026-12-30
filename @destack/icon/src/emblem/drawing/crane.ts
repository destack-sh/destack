import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `crane`. */
export const craneEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 48.4, y: 49.5 },
    parts: [
        { name: "cable", kind: "rod", path: "M80 34V56", width: 8 },
        { name: "stay", kind: "line", path: "M38 5L8 27M38 5L88 27", width: 5 },
        {
            name: "tower",
            kind: "body",
            fill: "paper",
            path: "M29 27L38 2L47 27V92H29Z",
            light: { x: 5, y: 0 },
        },
        { name: "tower", kind: "line", path: "M31 46L45 58L31 70L45 82", width: 4.6 },
        {
            name: "jib",
            kind: "body",
            fill: "hue",
            path: "M16 23L96 23Q98 23 98 25L98 34Q98 36 96 36L16 36Q14 36 14 34L14 25Q14 23 16 23Z",
        },
        {
            name: "weight",
            kind: "body",
            fill: "hue",
            path: "M3 21L17 21Q20 21 20 24L20 46Q20 49 17 49L3 49Q0 49 0 46L0 24Q0 21 3 21Z",
        },
        {
            name: "load",
            kind: "body",
            fill: "paper",
            path: "M67 54L93 54Q95 54 95 56L95 74Q95 76 93 76L67 76Q65 76 65 74L65 56Q65 54 67 54Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M17 84L59 84Q62 84 62 87L62 93Q62 96 59 96L17 96Q14 96 14 93L14 87Q14 84 17 84Z",
        },
    ],
    gesture: [{ feel: "swing", parts: ["cable", "load"], shift: { x: 0, y: -9 } }],
};
