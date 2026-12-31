import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `siren`. */
export const sirenEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "rays",
            kind: "line",
            path: "M50 3V12M17 13L23 20M83 13L77 20",
            width: 5,
            isLoose: true,
        },
        {
            name: "lamp",
            kind: "body",
            fill: "hue",
            path: "M23 76V52A27 27 0 0 1 77 52V76Z",
            light: { x: 11, y: 8 },
        },
        {
            name: "bulb",
            kind: "body",
            fill: "paper",
            path: "M41 54a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z",
            isFlat: true,
        },
        { name: "bulb", kind: "line", path: "M50 63V74", width: 4.6 },
        {
            name: "base",
            kind: "body",
            fill: "paper",
            path: "M17 73H83Q89 73 89 79V87Q89 93 83 93H17Q11 93 11 87V79Q11 73 17 73Z",
            light: { x: 17, y: 0 },
        },
    ],
    gesture: [
        { parts: ["rays"], shift: { x: 0, y: -4 } },
        { parts: ["lamp", "bulb"], turn: 7, pivot: { x: 50, y: 74 } },
    ],
};
