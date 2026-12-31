import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `snow-globe`. */
export const snowGlobeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 51.4 },
    parts: [
        {
            name: "base",
            kind: "body",
            fill: "hue",
            path: "M24 74H76L83 87Q84.6 91 80 91H20Q15.4 91 17 87Z",
        },
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M16 44a34 34 0 1 1 68 0a34 34 0 1 1 -68 0Z",
            light: { x: 13, y: 7 },
        },
        {
            name: "planet",
            kind: "body",
            fill: "hue",
            path: "M36.6 45a13.4 13.4 0 1 1 26.8 0a13.4 13.4 0 1 1 -26.8 0Z",
            isFlat: true,
        },
        {
            name: "planet",
            kind: "line",
            path: "M27.7 54A24 7 -22 0 0 72.3 36",
            width: 5.4,
            isRaised: true,
        },
        { name: "star", kind: "mark", path: "M30.4 27.4a3 3 0 1 1 6 0a3 3 0 1 1 -6 0Z" },
        {
            name: "star",
            kind: "mark",
            path: "M62.4 65a2.6 2.6 0 1 1 5.2 0a2.6 2.6 0 1 1 -5.2 0Z",
            isDetail: true,
        },
    ],
    gesture: [{ feel: "swing", turn: 13, pivot: { x: 50, y: 92 } }],
};
