import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `inbox`. */
export const inboxEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.7 },
    parts: [
        {
            name: "letter",
            kind: "body",
            fill: "paper",
            path: "M23.5 13.1L71.1 7.2Q74.1 6.9 74.5 9.9L79.1 47.6Q79.5 50.5 76.5 50.9L28.9 56.8Q25.9 57.1 25.5 54.1L20.9 16.4Q20.5 13.5 23.5 13.1Z",
        },
        { name: "letter", kind: "line", path: "M25 18L49 37L73 12", width: 5.4 },
        {
            name: "tray",
            kind: "body",
            fill: "paper",
            path: "M23 42L77 41L90 62V80Q90 88 82 88H18Q10 88 10 80V62Z",
        },
        {
            name: "tray",
            kind: "body",
            fill: "hue",
            path: "M10 62H34Q36.6 73 50 73T66 62H90V80Q90 88 82 88H18Q10 88 10 80Z",
            light: { x: 17, y: 0 },
        },
    ],
    gesture: [{ parts: ["letter"], shift: { x: 0, y: -9 } }],
};
