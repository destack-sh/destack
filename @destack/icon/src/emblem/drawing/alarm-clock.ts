import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `alarm-clock`. */
export const alarmClockEmblem: EmblemDrawing = {
    turn: -12,
    center: { x: 47.1, y: 47.4 },
    parts: [
        { name: "legs", kind: "rod", path: "M32 78L23 92M68 78L77 92", width: 8 },
        { name: "hammer", kind: "rod", path: "M50 9V24", width: 8 },
        { name: "bells", kind: "body", fill: "hue", path: "M11 41A20 20 0 0 1 41 13Z" },
        { name: "bells", kind: "body", fill: "hue", path: "M89 41A20 20 0 0 0 59 13Z" },
        {
            name: "face",
            kind: "body",
            fill: "paper",
            path: "M18 54a32 32 0 1 1 64 0a32 32 0 1 1 -64 0Z",
            light: { x: 13, y: 6 },
        },
        { name: "hands", kind: "line", path: "M34 43L50 55L67 43", width: 7 },
        { name: "hands", kind: "mark", path: "M45 55a5 5 0 1 1 10 0a5 5 0 1 1 -10 0Z" },
        { name: "smile", kind: "line", path: "M39 68Q50 76 61 68", width: 5.4, isDetail: true },
    ],
    gesture: [{ turn: 12, pivot: { x: 50, y: 92 }, shift: { x: 0, y: -5 } }],
};
