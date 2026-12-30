import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bone`. */
export const boneEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 53.8 },
    parts: [
        {
            name: "bone",
            kind: "body",
            fill: "paper",
            path: "M31 21C24 8 41 0 46 12L70 23C80 15 92 28 80 36C82 49 65 50 64 39L41 28C31 37 18 29 31 21Z",
        },
        {
            name: "bowl",
            kind: "body",
            fill: "hue",
            path: "M16 54H84L95 86Q97 93 90 93H10Q3 93 5 86Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "paw",
            kind: "mark",
            path: "M43 80a7 7 0 1 1 14 0a7 7 0 1 1 -14 0ZM35.2 71a3.8 3.8 0 1 1 7.6 0a3.8 3.8 0 1 1 -7.6 0ZM46.2 67a3.8 3.8 0 1 1 7.6 0a3.8 3.8 0 1 1 -7.6 0ZM57.2 71a3.8 3.8 0 1 1 7.6 0a3.8 3.8 0 1 1 -7.6 0Z",
        },
        {
            name: "rim",
            kind: "body",
            fill: "paper",
            path: "M15 46L85 46Q91 46 91 52L91 53Q91 59 85 59L15 59Q9 59 9 53L9 52Q9 46 15 46Z",
        },
    ],
    gesture: [{ parts: ["bone"], turn: -8, pivot: { x: 50, y: 46 }, shift: { x: 0, y: -5 } }],
};
