import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `presentation`. */
export const presentationEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 53.1 },
    parts: [
        { name: "legs", kind: "rod", path: "M42 76L30 96M58 76L70 96", width: 8 },
        {
            name: "screen",
            kind: "body",
            fill: "paper",
            path: "M13 22L87 22Q90 22 90 25L90 75Q90 78 87 78L13 78Q10 78 10 75L10 25Q10 22 13 22Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "bar",
            kind: "body",
            fill: "hue",
            path: "M10 14L90 14Q95 14 95 19L95 22Q95 27 90 27L10 27Q5 27 5 22L5 19Q5 14 10 14Z",
        },
        {
            name: "line",
            kind: "line",
            path: "M22 66L38 51L51 60L77 36",
            width: 8.6,
            isRaised: true,
        },
    ],
    gesture: [{ parts: ["line"], turn: -9, pivot: { x: 22, y: 66 } }],
};
