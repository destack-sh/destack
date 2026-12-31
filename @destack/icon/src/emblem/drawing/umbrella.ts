import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `umbrella`. */
export const umbrellaEmblem: EmblemDrawing = {
    turn: 13,
    center: { x: 50.1, y: 52.8 },
    parts: [
        { name: "tip", kind: "rod", path: "M50 14V25", width: 8 },
        { name: "handle", kind: "rod", path: "M50 50V83Q50 94 60.6 94T71.4 84", width: 8 },
        {
            name: "canopy",
            kind: "body",
            fill: "paper",
            path: "M7 58C7 35 26 21 50 21S93 35 93 58Q78 47 64 58Q50 47 36 58Q22 47 7 58Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "canopy",
            kind: "body",
            fill: "hue",
            path: "M50 21C40 31 36 43 36 58Q50 47 64 58C64 43 60 31 50 21Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "swing", turn: 16, pivot: { x: 62, y: 94 } }],
};
