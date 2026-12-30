import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `rocket`. */
export const rocketEmblem: EmblemDrawing = {
    turn: 24,
    center: { x: 44.9, y: 56.3 },
    parts: [
        { name: "body", kind: "body", fill: "hue", path: "M41.5 81.5H60.1L50.8 103.5Z" },
        { name: "body", kind: "body", fill: "hue", path: "M33.4 53.6L12.5 73.4V89.6L34.6 80.3Z" },
        { name: "body", kind: "body", fill: "hue", path: "M68.2 53.6L89.1 73.4V89.6L67.1 80.3Z" },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M50.8 -0.9C70.1 13.7 75.2 38.6 69.4 82.6H32.3C26.5 38.6 31.6 13.7 50.8 -0.9Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M41.1 37.4a9.7 9.7 0 1 1 19.5 0a9.7 9.7 0 1 1 -19.5 0Z",
        },
    ],
    gesture: [{ feel: "pass", shift: { x: 0, y: -135 } }],
};
