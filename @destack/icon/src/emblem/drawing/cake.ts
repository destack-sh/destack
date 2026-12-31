import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `cake`. */
export const cakeEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 51.1, y: 50.7 },
    parts: [
        {
            name: "side",
            kind: "body",
            fill: "paper",
            path: "M3 45H97V83Q97 90 90 90H10Q3 90 3 83Z",
            light: { x: 19, y: 0 },
        },
        {
            name: "cream",
            kind: "body",
            fill: "hue",
            path: "M3 62L97 62Q97 62 97 62L97 73Q97 73 97 73L3 73Q3 73 3 73L3 62Q3 62 3 62Z",
            isFlat: true,
        },
        {
            name: "icing",
            kind: "body",
            fill: "hue",
            path: "M7 38L60 16Q92 17 97 40V50Q91 63 84 52Q77 68 69 53Q62 61 55 52Q46 66 38 53Q31 60 24 52Q14 58 5 50Q0 42 7 38Z",
        },
        {
            name: "cherry",
            kind: "body",
            fill: "paper",
            path: "M53 21a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
        },
        { name: "cherry", kind: "line", path: "M65 11Q67 3 75 1", width: 5, isLoose: true },
    ],
    gesture: [{ parts: ["cherry"], shift: { x: 0, y: -8 } }],
};
