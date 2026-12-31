import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `pizza`. */
export const pizzaEmblem: EmblemDrawing = {
    turn: 12,
    center: { x: 52.9, y: 43 },
    parts: [
        {
            name: "slice",
            kind: "body",
            fill: "paper",
            path: "M12 22H88L54 94Q50 100 46 94Z",
            light: { x: 16, y: 0 },
        },
        {
            name: "salami",
            kind: "body",
            fill: "hue",
            path: "M30 41a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z",
            isFlat: true,
        },
        {
            name: "salami",
            kind: "body",
            fill: "hue",
            path: "M53 48a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
            isFlat: true,
        },
        {
            name: "salami",
            kind: "body",
            fill: "hue",
            path: "M40.5 69a7.5 7.5 0 1 1 15 0a7.5 7.5 0 1 1 -15 0Z",
            isFlat: true,
        },
        {
            name: "crust",
            kind: "body",
            fill: "hue",
            path: "M15 9Q50 -1 85 9Q95 12 93 21T81 28Q50 19 19 28Q9 30 7 21T15 9Z",
        },
    ],
    gesture: [{ turn: -12, pivot: { x: 50, y: 6 } }],
};
