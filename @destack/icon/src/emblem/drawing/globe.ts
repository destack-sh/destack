import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `globe`. */
export const globeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 54, y: 49.5 },
    parts: [
        { name: "arc", kind: "rod", path: "M71 5A46 46 0 0 1 24 85M50 86V90", width: 9 },
        {
            name: "ball",
            kind: "body",
            fill: "paper",
            path: "M10 43a34 34 0 1 1 68 0a34 34 0 1 1 -68 0Z",
            light: { x: 13, y: 7 },
        },
        {
            name: "land",
            kind: "body",
            fill: "hue",
            path: "M20 28Q30 14 44 18Q50 26 40 32Q36 42 26 40Q18 36 20 28Z",
            isFlat: true,
        },
        {
            name: "land",
            kind: "body",
            fill: "hue",
            path: "M46 46Q58 38 66 46Q66 60 54 66Q46 58 46 46Z",
            isFlat: true,
        },
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M31 86L71 86Q76 86 76 91L76 92Q76 97 71 97L31 97Q26 97 26 92L26 91Q26 86 31 86Z",
        },
    ],
    gesture: [{ feel: "roll", parts: ["ball", "land"], turn: 360, pivot: { x: 44, y: 43 } }],
};
