import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `lighthouse`. */
export const lighthouseEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 52.4 },
    parts: [
        {
            name: "tower",
            kind: "body",
            fill: "paper",
            path: "M34 35H66L75 88H25Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M31.500 50H68.500L71.500 68H28.500Z",
            isFlat: true,
        },
        {
            name: "lamp",
            kind: "body",
            fill: "hue",
            path: "M37 16L63 16Q64 16 64 17L64 36Q64 37 63 37L37 37Q36 37 36 36L36 17Q36 16 37 16Z",
        },
        { name: "roof", kind: "body", fill: "paper", path: "M29 18L46 2Q50 -1 54 2L71 18Z" },
        {
            name: "gallery",
            kind: "body",
            fill: "paper",
            path: "M29 31L71 31Q74 31 74 34L74 38Q74 41 71 41L29 41Q26 41 26 38L26 34Q26 31 29 31Z",
        },
        {
            name: "rock",
            kind: "body",
            fill: "hue",
            path: "M15 83L85 83Q91 83 91 89L91 90Q91 96 85 96L15 96Q9 96 9 90L9 89Q9 83 15 83Z",
        },
    ],
    gesture: [{ parts: ["roof", "lamp"], shift: { x: 0, y: -6 } }],
};
