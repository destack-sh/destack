import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `id-card`. */
export const idCardEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 49.7, y: 46.5 },
    parts: [
        { name: "strap", kind: "body", fill: "hue", path: "M27 -16H41L56 27H45Z" },
        { name: "strap", kind: "body", fill: "hue", path: "M73 -16H59L44 27H55Z" },
        { name: "clip", kind: "rod", path: "M50 24V36", width: 8 },
        {
            name: "card",
            kind: "body",
            fill: "paper",
            path: "M27 35L73 35Q81 35 81 43L81 82Q81 90 73 90L27 90Q19 90 19 82L19 43Q19 35 27 35Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "card",
            kind: "mark",
            path: "M30.4 55a7.6 7.6 0 1 1 15.2 0a7.6 7.6 0 1 1 -15.2 0Z",
        },
        { name: "card", kind: "mark", path: "M25.6 78.4C25.6 69 30 66 38 66S50.4 69 50.4 78.4Z" },
        { name: "card", kind: "line", path: "M58.6 55H69", width: 5 },
        { name: "card", kind: "line", path: "M58.6 67.4H66", width: 5 },
    ],
    gesture: [{ feel: "swing", parts: ["clip", "card"], turn: 13, pivot: { x: 50, y: 6 } }],
};
