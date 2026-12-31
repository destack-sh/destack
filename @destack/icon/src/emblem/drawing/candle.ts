import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `candle`. */
export const candleEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 54.3, y: 49.9 },
    parts: [
        {
            name: "flame",
            kind: "body",
            fill: "hue",
            path: "M50 -2C60 10 65 17 65 25A15 15 0 0 1 35 25C35 17 41 11 50 -2Z",
        },
        { name: "wick", kind: "line", path: "M50 28V42", width: 5 },
        { name: "ring", kind: "rod", path: "M74 76A11 11 0 1 1 78 92", width: 8 },
        {
            name: "wax",
            kind: "body",
            fill: "paper",
            path: "M33 46Q33 41 38 41H62Q67 41 67 46V86H33Z",
            light: { x: 9, y: 0 },
        },
        { name: "dish", kind: "body", fill: "hue", path: "M12 78H84Q82 95 68 95H28Q14 95 12 78Z" },
    ],
    gesture: [{ feel: "swing", parts: ["flame"], turn: 11, pivot: { x: 50, y: 40 } }],
};
