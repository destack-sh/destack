import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `landmark`. */
export const landmarkEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 52.1 },
    parts: [
        {
            name: "columns",
            kind: "body",
            fill: "paper",
            path: "M18 42L31 42Q32 42 32 43L32 79Q32 80 31 80L18 80Q17 80 17 79L17 43Q17 42 18 42Z",
        },
        {
            name: "columns",
            kind: "body",
            fill: "paper",
            path: "M43.5 42L56.5 42Q57.5 42 57.5 43L57.5 79Q57.5 80 56.5 80L43.5 80Q42.5 80 42.5 79L42.5 43Q42.5 42 43.5 42Z",
        },
        {
            name: "columns",
            kind: "body",
            fill: "paper",
            path: "M69 42L82 42Q83 42 83 43L83 79Q83 80 82 80L69 80Q68 80 68 79L68 43Q68 42 69 42Z",
        },
        {
            name: "roof",
            kind: "body",
            fill: "paper",
            path: "M47 8Q50 6 53 8L91 31Q95 34 95 38V44H5V38Q5 34 9 31Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "coin",
            kind: "body",
            fill: "hue",
            path: "M40 29a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z",
            isFlat: true,
        },
        {
            name: "step",
            kind: "body",
            fill: "hue",
            path: "M8 77L92 77Q95 77 95 80L95 89Q95 92 92 92L8 92Q5 92 5 89L5 80Q5 77 8 77Z",
        },
    ],
    gesture: [{ parts: ["roof", "coin"], shift: { x: 0, y: -8 } }],
};
