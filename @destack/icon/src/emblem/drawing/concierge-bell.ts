import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `concierge-bell`. */
export const conciergeBellEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.3, y: 52.4 },
    parts: [
        { name: "stem", kind: "rod", path: "M50 34V18", width: 9 },
        {
            name: "button",
            kind: "body",
            fill: "hue",
            path: "M42 8L58 8Q64 8 64 14L64 15Q64 21 58 21L42 21Q36 21 36 15L36 14Q36 8 42 8Z",
        },
        {
            name: "dome",
            kind: "body",
            fill: "paper",
            path: "M12 72A38 42 0 0 1 88 72Z",
            light: { x: 16, y: 0 },
        },
        { name: "shine", kind: "line", path: "M27 60Q31 46 42 42", width: 5.4 },
        {
            name: "base",
            kind: "body",
            fill: "hue",
            path: "M10 69L90 69Q97 69 97 76L97 80Q97 87 90 87L10 87Q3 87 3 80L3 76Q3 69 10 69Z",
        },
    ],
    gesture: [{ parts: ["button", "stem"], shift: { x: 0, y: 7 } }],
};
