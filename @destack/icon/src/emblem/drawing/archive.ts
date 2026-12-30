import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `archive`. */
export const archiveEmblem: EmblemDrawing = {
    turn: -3,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "sheet",
            kind: "body",
            fill: "paper",
            path: "M27 12L66 9Q69 8.8 69.2 11.8L71 40L29 43L25 15Q24.6 12.2 27 12Z",
        },
        { name: "sheet", kind: "line", path: "M36 22.4L58 20.8", width: 5.4 },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M17 46H83L81 82Q80.6 90 73 90H27Q19.4 90 19 82Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "box",
            kind: "body",
            fill: "hue",
            path: "M17 32H83Q89 32 89 38V45Q89 51 83 51H17Q11 51 11 45V38Q11 32 17 32Z",
        },
        { name: "box", kind: "line", path: "M39 66.6L61 66", width: 6.4 },
    ],
    gesture: [{ parts: ["sheet"], shift: { x: 0, y: -8 } }],
};
