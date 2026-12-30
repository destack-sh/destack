import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `square-check`. */
export const squareCheckEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 53.8, y: 51.3 },
    parts: [
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M25.4 27.6L68.4 26.4Q76.8 26.4 77 34.8L78.2 79Q78.2 87.2 70 87.4L27.4 88.6Q19 88.6 18.8 80.2L17.6 36Q17.4 27.8 25.4 27.6Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "tick",
            kind: "line",
            path: "M33.4 55Q41.8 60.6 48.4 70.4Q61.6 42.6 88.4 17.6",
            width: 11.5,
            isRaised: true,
        },
    ],
    gesture: [{ parts: ["tick"], turn: 9, pivot: { x: 44, y: 68 }, shift: { x: 0, y: -9 } }],
};
