import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `app-window`. */
export const appWindowEmblem: EmblemDrawing = {
    turn: -3,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M20 17H80Q89 17 89 26V75Q89 84 80 84H20Q11 84 11 75V26Q11 17 20 17Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M20 17H80Q89 17 89 26V39H11V26Q11 17 20 17Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M21 28a5.4 5.4 0 1 1 10.8 0a5.4 5.4 0 1 1 -10.8 0Z",
            isFlat: true,
        },
        { name: "body", kind: "line", path: "M43 28H78", width: 5.4 },
        { name: "text", kind: "line", path: "M25 54H56M25 67.6H44", width: 5.8 },
    ],
    gesture: [{ shift: { x: 0, y: -7 } }],
};
