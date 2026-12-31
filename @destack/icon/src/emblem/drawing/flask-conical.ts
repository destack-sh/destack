import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `flask-conical`. */
export const flaskConicalEmblem: EmblemDrawing = {
    turn: 7,
    center: { x: 47.1, y: 53.4 },
    parts: [
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M37 12H63V38L89 82Q94 94 82 94H18Q6 94 11 82L37 38Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "liquid",
            kind: "body",
            fill: "hue",
            path: "M29 59Q40 53 50 59T71 59L84 81Q88 89 80 89H20Q12 89 16 81Z",
            isFlat: true,
        },
        {
            name: "bubble",
            kind: "body",
            fill: "paper",
            path: "M36.5 75a5.5 5.5 0 1 1 11 0a5.5 5.5 0 1 1 -11 0Z",
            isFlat: true,
        },
        {
            name: "bubble",
            kind: "body",
            fill: "paper",
            path: "M56 70a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z",
            isFlat: true,
        },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M34 4L66 4Q70 4 70 8L70 13Q70 17 66 17L34 17Q30 17 30 13L30 8Q30 4 34 4Z",
        },
    ],
    gesture: [{ feel: "swing", turn: -15, pivot: { x: 50, y: 90 } }],
};
