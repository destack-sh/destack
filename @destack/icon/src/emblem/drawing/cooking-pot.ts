import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `cooking-pot`. */
export const cookingPotEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 51.5 },
    parts: [
        {
            name: "ears",
            kind: "body",
            fill: "hue",
            path: "M5 47L13 47Q18 47 18 52L18 57Q18 62 13 62L5 62Q0 62 0 57L0 52Q0 47 5 47Z",
        },
        {
            name: "ears",
            kind: "body",
            fill: "hue",
            path: "M87 47L95 47Q100 47 100 52L100 57Q100 62 95 62L87 62Q82 62 82 57L82 52Q82 47 87 47Z",
        },
        {
            name: "pot",
            kind: "body",
            fill: "paper",
            path: "M11 40H89V76Q89 92 73 92H27Q11 92 11 76Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "knob",
            kind: "body",
            fill: "paper",
            path: "M42 14a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
        },
        { name: "lid", kind: "body", fill: "hue", path: "M8 42Q10 20 50 20T92 42Z" },
    ],
    gesture: [
        { parts: ["lid", "knob"], turn: -8, pivot: { x: 12, y: 42 }, shift: { x: 0, y: -5 } },
    ],
};
