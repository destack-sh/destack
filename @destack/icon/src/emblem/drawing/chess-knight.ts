import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `chess-knight`. */
export const chessKnightEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 50.9 },
    parts: [
        {
            name: "horse",
            kind: "body",
            fill: "paper",
            path: "M31 80C30 64 48 58 46 47C38 50 32 58 23 56C13 54 12 46 17 40L30 20Q35 9 46 9L53 0L60 11C82 18 87 46 72 80Z",
            light: { x: 14, y: 0 },
        },
        { name: "eye", kind: "mark", path: "M39.5 26a4.5 4.5 0 1 1 9 0a4.5 4.5 0 1 1 -9 0Z" },
        { name: "mane", kind: "line", path: "M62 27Q70 42 65 58", width: 6 },
        {
            name: "base",
            kind: "body",
            fill: "hue",
            path: "M20 77L80 77Q85 77 85 82L85 90Q85 95 80 95L20 95Q15 95 15 90L15 82Q15 77 20 77Z",
        },
    ],
    gesture: [{ shift: { x: 0, y: -11 } }],
};
