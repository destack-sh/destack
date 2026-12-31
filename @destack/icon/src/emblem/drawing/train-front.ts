import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `train-front`. */
export const trainFrontEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 51.8 },
    parts: [
        { name: "rails", kind: "rod", path: "M29 82L16 98M71 82L84 98", width: 9 },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M34 4H66Q84 4 84 24V72Q84 84 72 84H28Q16 84 16 72V24Q16 4 34 4Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "window",
            kind: "body",
            fill: "hue",
            path: "M32 19L65 19Q70 19 70 24L70 41Q70 46 65 46L32 46Q27 46 27 41L27 24Q27 19 32 19Z",
            isFlat: true,
        },
        {
            name: "lights",
            kind: "mark",
            path: "M26.5 61a5.5 5.5 0 1 1 11 0a5.5 5.5 0 1 1 -11 0ZM58.5 61a5.5 5.5 0 1 1 11 0a5.5 5.5 0 1 1 -11 0Z",
        },
        {
            name: "bumper",
            kind: "body",
            fill: "hue",
            path: "M15 73L85 73Q90 73 90 78L90 82Q90 87 85 87L15 87Q10 87 10 82L10 78Q10 73 15 73Z",
        },
    ],
    gesture: [{ parts: ["body", "window", "lights", "bumper"], shift: { x: 0, y: -6 } }],
};
