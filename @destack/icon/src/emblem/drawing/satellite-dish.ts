import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `satellite-dish`. */
export const satelliteDishEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 47.6, y: 50.1 },
    parts: [
        { name: "stand", kind: "body", fill: "hue", path: "M36 62L23 91H61L53 72Z" },
        { name: "dish", kind: "body", fill: "shade", path: "M19.4 20.4A37 27 45 0 0 71.7 72.7Z" },
        {
            name: "dish",
            kind: "body",
            fill: "paper",
            path: "M19.4 20.4A37 12 45 1 1 71.7 72.7A37 12 45 1 1 19.4 20.4Z",
        },
        { name: "arm", kind: "rod", path: "M45.6 46.6L66 26.4", width: 8 },
        {
            name: "bulb",
            kind: "body",
            fill: "hue",
            path: "M61 23.4a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
        },
        {
            name: "wave",
            kind: "line",
            path: "M76 7.4Q88.6 11.4 91.6 24",
            width: 5.4,
            isLoose: true,
            isDetail: true,
        },
    ],
    gesture: [{ parts: ["dish", "arm", "bulb", "wave"], turn: -15, pivot: { x: 42, y: 66 } }],
};
