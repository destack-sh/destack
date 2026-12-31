import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `typewriter`. */
export const typewriterEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 51.4 },
    parts: [
        { name: "sheet", kind: "body", fill: "paper", path: "M30 7H70V44H30Z" },
        { name: "sheet", kind: "line", path: "M39 19H61M39 30H52", width: 5 },
        {
            name: "roller",
            kind: "body",
            fill: "hue",
            path: "M16 38L84 38Q90 38 90 44L90 46Q90 52 84 52L16 52Q10 52 10 46L10 44Q10 38 16 38Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M19 52H81L91 84Q92.4 91 85 91H15Q7.6 91 9 84Z",
            light: { x: 17, y: 0 },
        },
        { name: "keys", kind: "mark", path: "M27 64.6a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
        { name: "keys", kind: "mark", path: "M39.6 64.6a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
        { name: "keys", kind: "mark", path: "M52.4 64.6a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
        { name: "keys", kind: "mark", path: "M65 64.6a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
        { name: "keys", kind: "line", path: "M34 79H66", width: 6 },
    ],
    gesture: [{ parts: ["sheet"], shift: { x: 0, y: -9 } }],
};
