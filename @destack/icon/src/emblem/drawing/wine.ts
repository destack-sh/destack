import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `wine`. */
export const wineEmblem: EmblemDrawing = {
    turn: 9,
    center: { x: 50.6, y: 46.4 },
    parts: [
        { name: "stem", kind: "rod", path: "M50 54V88", width: 9 },
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M22 4H78Q86 56 50 58Q14 56 22 4Z",
            light: { x: 13, y: 0 },
        },
        {
            name: "drink",
            kind: "body",
            fill: "hue",
            path: "M20.500 27Q35 33 50 27T79.500 27Q77 52 50 53T20.500 27Z",
            isFlat: true,
        },
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M30 85L70 85Q75 85 75 90L75 91Q75 96 70 96L30 96Q25 96 25 91L25 90Q25 85 30 85Z",
        },
    ],
    gesture: [{ feel: "swing", turn: -15, pivot: { x: 50, y: 94 } }],
};
