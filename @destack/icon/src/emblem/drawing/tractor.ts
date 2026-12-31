import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tractor`. */
export const tractorEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 53.7 },
    parts: [
        { name: "pipe", kind: "rod", path: "M80 46V20", width: 9 },
        { name: "body", kind: "body", fill: "hue", path: "M22 48V12H60V44H88Q95 44 95 51V73H40Z" },
        {
            name: "window",
            kind: "body",
            fill: "paper",
            path: "M34 21L49 21Q51 21 51 23L51 40Q51 42 49 42L34 42Q32 42 32 40L32 23Q32 21 34 21Z",
            isFlat: true,
        },
        {
            name: "wheel1",
            kind: "body",
            fill: "paper",
            path: "M3 67a27 27 0 1 1 54 0a27 27 0 1 1 -54 0Z",
            light: { x: 11, y: 5 },
        },
        {
            name: "wheel1",
            kind: "body",
            fill: "hue",
            path: "M20 67a10 10 0 1 1 20 0a10 10 0 1 1 -20 0Z",
            isFlat: true,
        },
        {
            name: "wheel2",
            kind: "body",
            fill: "paper",
            path: "M67 79a15 15 0 1 1 30 0a15 15 0 1 1 -30 0Z",
        },
        { name: "wheel2", kind: "mark", path: "M77 79a5 5 0 1 1 10 0a5 5 0 1 1 -10 0Z" },
    ],
    gesture: [{ feel: "pass", shift: { x: 125, y: 0 } }],
};
