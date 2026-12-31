import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `gift`. */
export const giftEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 49.3, y: 52.9 },
    parts: [
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M15 49H85V86Q85 93 78 93H22Q15 93 15 86Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "ribbon",
            kind: "body",
            fill: "hue",
            path: "M41 49L59 49Q59 49 59 49L59 93Q59 93 59 93L41 93Q41 93 41 93L41 49Q41 49 41 49Z",
            isFlat: true,
        },
        {
            name: "lid",
            kind: "body",
            fill: "paper",
            path: "M12 34L88 34Q92 34 92 38L92 49Q92 53 88 53L12 53Q8 53 8 49L8 38Q8 34 12 34Z",
        },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M41 34L59 34Q59 34 59 34L59 53Q59 53 59 53L41 53Q41 53 41 53L41 34Q41 34 41 34Z",
            isFlat: true,
        },
        {
            name: "bow",
            kind: "body",
            fill: "hue",
            path: "M50 34C32 36 18 30 21 17C25 4 43 13 50 32Z",
        },
        {
            name: "bow",
            kind: "body",
            fill: "hue",
            path: "M50 34C68 36 82 30 79 17C75 4 57 13 50 32Z",
        },
        {
            name: "knot",
            kind: "body",
            fill: "paper",
            path: "M42.5 31a7.5 7.5 0 1 1 15 0a7.5 7.5 0 1 1 -15 0Z",
        },
    ],
    gesture: [
        {
            parts: ["lid", "bow", "knot"],
            turn: -6,
            pivot: { x: 10, y: 50 },
            shift: { x: 0, y: -5 },
        },
    ],
};
