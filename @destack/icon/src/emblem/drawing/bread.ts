import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bread`. */
export const breadEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 49.3, y: 50.1 },
    parts: [
        {
            name: "loaf",
            kind: "body",
            fill: "hue",
            path: "M30 13H76Q99 15 98 34Q97 43 90 47V80Q90 89 81 89H32Z",
            light: { x: 15, y: 0 },
        },
        { name: "loaf", kind: "line", path: "M69 21Q76 26 76 36", width: 5.4 },
        {
            name: "crust",
            kind: "body",
            fill: "hue",
            path: "M12 48Q0 42 2 30Q6 13 32 13T62 30Q64 42 53 48V80Q53 89 44 89H21Q12 89 12 80Z",
        },
        {
            name: "slice",
            kind: "body",
            fill: "paper",
            path: "M22 42Q12 38 13 31Q17 23 32 23T51 31Q52 38 43 42V75Q43 79 39 79H26Q22 79 22 75Z",
            isFlat: true,
        },
    ],
    gesture: [
        { parts: ["crust", "slice"], turn: -9, pivot: { x: 32, y: 89 }, shift: { x: -5, y: 0 } },
    ],
};
