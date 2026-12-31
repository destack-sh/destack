import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bath`. */
export const bathEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51.3, y: 52.4 },
    parts: [
        { name: "feet", kind: "rod", path: "M27 84L22 94M73 84L78 94", width: 9 },
        { name: "tap", kind: "rod", path: "M80 42V18Q80 7 69 7T58 19", width: 9 },
        {
            name: "tub",
            kind: "body",
            fill: "paper",
            path: "M8 46H92V56Q92 86 66 86H34Q8 86 8 56Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M8 38L92 38Q99 38 99 45L99 45Q99 52 92 52L8 52Q1 52 1 45L1 45Q1 38 8 38Z",
        },
    ],
    gesture: [{ parts: ["tap"], shift: { x: 0, y: -5 } }],
};
