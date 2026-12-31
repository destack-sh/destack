import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `store`. */
export const storeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 49.9 },
    parts: [
        {
            name: "wall",
            kind: "body",
            fill: "paper",
            path: "M16 38L84 38Q87 38 87 41L87 89Q87 92 84 92L16 92Q13 92 13 89L13 41Q13 38 16 38Z",
            light: { x: 16, y: 0 },
        },
        { name: "door", kind: "mark", path: "M56 91V63Q56 60 59 60H70Q73 60 73 63V91Z" },
        {
            name: "window",
            kind: "body",
            fill: "hue",
            path: "M25 60L44 60Q46 60 46 62L46 76Q46 78 44 78L25 78Q23 78 23 76L23 62Q23 60 25 60Z",
            isFlat: true,
        },
        {
            name: "awning",
            kind: "body",
            fill: "paper",
            path: "M17 9H83L95 38Q95 51 84 51T72.500 41Q72 51 61 51T50 41Q50 51 39 51T27.500 41Q27 51 16 51T5 38Z",
        },
        {
            name: "awning",
            kind: "body",
            fill: "hue",
            path: "M17 9H33.500L27.500 41Q27 51 16 51T5 38Z",
            isFlat: true,
        },
        {
            name: "awning",
            kind: "body",
            fill: "hue",
            path: "M50 9H66.500L72.500 41Q72 51 61 51T50 41Z",
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["awning"], shift: { x: 0, y: -7 } }],
};
