import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bike`. */
export const bikeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 54.1 },
    parts: [
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M-2 67a23 23 0 1 1 46 0a23 23 0 1 1 -46 0ZM8 67a13 13 0 1 0 26 0a13 13 0 1 0 -26 0Z",
            light: { x: 7, y: 0 },
        },
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M56 67a23 23 0 1 1 46 0a23 23 0 1 1 -46 0ZM66 67a13 13 0 1 0 26 0a13 13 0 1 0 -26 0Z",
            light: { x: 7, y: 0 },
        },
        {
            name: "frame",
            kind: "rod",
            path: "M21 67L37 38H67L79 67M37 38L49 67H21M49 67L67 38L62 20H76M37 38L34 28",
            width: 9,
        },
        {
            name: "saddle",
            kind: "body",
            fill: "hue",
            path: "M26 20L43 20Q48 20 48 25L48 26Q48 31 43 31L26 31Q21 31 21 26L21 25Q21 20 26 20Z",
        },
    ],
    gesture: [{ feel: "pass", shift: { x: 125, y: 0 } }],
};
