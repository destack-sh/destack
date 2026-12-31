import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `lightbulb`. */
export const lightbulbEmblem: EmblemDrawing = {
    turn: 6,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "base",
            kind: "body",
            fill: "paper",
            path: "M41 72H59Q65 72 65 78V86Q65 92 59 92H41Q35 92 35 86V78Q35 72 41 72Z",
        },
        { name: "base", kind: "line", path: "M36 82H64", width: 4.6 },
        {
            name: "bulb",
            kind: "body",
            fill: "hue",
            path: "M50 4A33 33 0 0 1 70.5 63Q66 67 65 75H35Q34 67 29.5 63A33 33 0 0 1 50 4Z",
            light: { x: 12, y: 9 },
        },
        { name: "wire", kind: "line", path: "M43 74L39 47L50 55L61 47L57 74", width: 4.6 },
    ],
    gesture: [{ turn: -10, pivot: { x: 50, y: 92 }, shift: { x: 0, y: -5 } }],
};
