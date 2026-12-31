import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `shield`. */
export const shieldEmblem: EmblemDrawing = {
    turn: 4,
    center: { x: 50, y: 51 },
    parts: [
        {
            name: "shield",
            kind: "body",
            fill: "paper",
            path: "M50 5Q68 18 90 18V48Q90 80 50 97Q10 80 10 48V18Q32 18 50 5Z",
            light: { x: 17, y: 6 },
        },
        {
            name: "half",
            kind: "body",
            fill: "hue",
            path: "M50 5V97Q10 80 10 48V18Q32 18 50 5Z",
            isFlat: true,
        },
    ],
    gesture: [{ turn: -9, pivot: { x: 50, y: 95 }, shift: { x: 0, y: -5 } }],
};
