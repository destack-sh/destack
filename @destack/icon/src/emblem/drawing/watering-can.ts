import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `watering-can`. */
export const wateringCanEmblem: EmblemDrawing = {
    turn: -6,
    center: { x: 54.2, y: 53.5 },
    parts: [
        {
            name: "handle",
            kind: "rod",
            path: "M78 46H84Q96 46 94 61T78 79M44 36Q48 14 72 20V38",
            width: 9,
        },
        { name: "spout", kind: "rod", path: "M40 74L20 46", width: 10 },
        { name: "rose", kind: "body", fill: "hue", path: "M5 48L26 31L32 40L12 57Z" },
        {
            name: "can",
            kind: "body",
            fill: "paper",
            path: "M39 40H78L82 91H35Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M37 35L80 35Q84 35 84 39L84 43Q84 47 80 47L37 47Q33 47 33 43L33 39Q33 35 37 35Z",
        },
    ],
    gesture: [{ turn: -13, pivot: { x: 82, y: 91 } }],
};
