import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `drama`. */
export const dramaEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 48.2 },
    parts: [
        {
            name: "sad",
            kind: "body",
            fill: "hue",
            path: "M42 10Q70 16 97 3V34Q96 66 72 70Q42 66 42 34Z",
        },
        {
            name: "happy",
            kind: "body",
            fill: "paper",
            path: "M3 24Q34 35 66 22V58Q64 91 35 95Q5 91 3 58Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "eyes",
            kind: "mark",
            path: "M13 49Q21 38 29 49Q21 46 13 49ZM40 49Q48 38 56 48Q48 45 40 49Z",
        },
        { name: "mouth", kind: "mark", path: "M16 62Q35 70 53 61Q50 82 35 82T16 62Z" },
    ],
    gesture: [
        { parts: ["happy", "eyes", "mouth"], turn: -9, pivot: { x: 34, y: 95 } },
        { parts: ["sad"], turn: 7, pivot: { x: 70, y: 70 } },
    ],
};
