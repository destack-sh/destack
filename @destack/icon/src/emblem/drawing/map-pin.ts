import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `map-pin`. */
export const mapPinEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "ground",
            kind: "body",
            fill: "paper",
            path: "M22 86a28 9 0 1 1 56 0a28 9 0 1 1 -56 0Z",
        },
        {
            name: "pin",
            kind: "body",
            fill: "hue",
            path: "M50 88Q17 57 17 36A33 33 0 0 1 83 36Q83 57 50 88Z",
            light: { x: 12, y: 7 },
        },
        {
            name: "hole",
            kind: "body",
            fill: "paper",
            path: "M37.5 36a12.5 12.5 0 1 1 25.0 0a12.5 12.5 0 1 1 -25.0 0Z",
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["pin", "hole"], shift: { x: 0, y: -10 } }],
};
