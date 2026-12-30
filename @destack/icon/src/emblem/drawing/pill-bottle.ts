import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `pill-bottle`. */
export const pillBottleEmblem: EmblemDrawing = {
    turn: 8,
    center: { x: 50, y: 48.8 },
    parts: [
        {
            name: "bottle",
            kind: "body",
            fill: "paper",
            path: "M28 24H72V30Q82 32 82 42V86Q82 94 74 94H26Q18 94 18 86V42Q18 32 28 30Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "label",
            kind: "body",
            fill: "hue",
            path: "M19 48L69 48Q70 48 70 49L70 78Q70 79 69 79L19 79Q18 79 18 78L18 49Q18 48 19 48Z",
            isFlat: true,
        },
        {
            name: "cross",
            kind: "body",
            fill: "paper",
            path: "M39 53H49V58.500H54.500V68.500H49V74H39V68.500H33.500V58.500H39Z",
            isFlat: true,
        },
        {
            name: "cap",
            kind: "body",
            fill: "hue",
            path: "M22 5L78 5Q83 5 83 10L83 23Q83 28 78 28L22 28Q17 28 17 23L17 10Q17 5 22 5Z",
        },
    ],
    gesture: [{ parts: ["cap"], turn: -9, pivot: { x: 20, y: 28 }, shift: { x: 0, y: -3 } }],
};
