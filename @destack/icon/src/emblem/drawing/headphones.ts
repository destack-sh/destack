import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `headphones`. */
export const headphonesEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.2, y: 50.5 },
    parts: [
        { name: "band", kind: "rod", path: "M17 58V46A33 33 0 0 1 83 46V58", width: 13 },
        {
            name: "cups",
            kind: "body",
            fill: "paper",
            path: "M30 50L33 50Q39 50 39 56L39 82Q39 88 33 88L30 88Q24 88 24 82L24 56Q24 50 30 50Z",
        },
        {
            name: "cups",
            kind: "body",
            fill: "paper",
            path: "M67 50L70 50Q76 50 76 56L76 82Q76 88 70 88L67 88Q61 88 61 82L61 56Q61 50 67 50Z",
        },
        {
            name: "cups",
            kind: "body",
            fill: "hue",
            path: "M16 47L19 47Q30 47 30 58L30 80Q30 91 19 91L16 91Q5 91 5 80L5 58Q5 47 16 47Z",
        },
        {
            name: "cups",
            kind: "body",
            fill: "hue",
            path: "M81 47L84 47Q95 47 95 58L95 80Q95 91 84 91L81 91Q70 91 70 80L70 58Q70 47 81 47Z",
            light: { x: 8, y: 0 },
        },
    ],
    gesture: [{ turn: 9, pivot: { x: 50, y: 90 }, shift: { x: 0, y: -4 } }],
};
