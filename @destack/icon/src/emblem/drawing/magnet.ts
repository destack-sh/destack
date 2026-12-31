import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `magnet`. */
export const magnetEmblem: EmblemDrawing = {
    turn: 22,
    center: { x: 51.4, y: 44.7 },
    parts: [
        {
            name: "bow",
            kind: "body",
            fill: "hue",
            path: "M10 12H37V50A13 13 0 0 0 63 50V12H90V50A40 40 0 0 1 10 50Z",
            light: { x: 17, y: 0 },
        },
        { name: "tips", kind: "body", fill: "paper", path: "M10 10H37V31H10Z" },
        { name: "tips", kind: "body", fill: "paper", path: "M63 10H90V31H63Z" },
    ],
    gesture: [{ shift: { x: 0, y: -9 } }],
};
