import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `microscope`. */
export const microscopeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.2, y: 47.4 },
    parts: [
        { name: "arm", kind: "rod", path: "M52 20Q86 30 84 58Q82 76 62 82", width: 12 },
        {
            name: "tube",
            kind: "body",
            fill: "paper",
            path: "M37.5 3.8L52.9 8.2Q56.7 9.3 55.6 13.2L43.5 55.5Q42.4 59.3 38.5 58.2L23.1 53.8Q19.3 52.7 20.4 48.8L32.5 6.5Q33.6 2.7 37.5 3.8Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "eyepiece",
            kind: "body",
            fill: "hue",
            path: "M39.3 -4.2L56.6 0.8Q59.5 1.6 58.6 4.5L56.4 12.2Q55.6 15 52.7 14.2L35.4 9.2Q32.5 8.4 33.4 5.5L35.6 -2.2Q36.4 -5 39.3 -4.2Z",
        },
        {
            name: "stage",
            kind: "body",
            fill: "hue",
            path: "M15 62L55 62Q58 62 58 65L58 70Q58 73 55 73L15 73Q12 73 12 70L12 65Q12 62 15 62Z",
        },
        {
            name: "foot",
            kind: "body",
            fill: "paper",
            path: "M18 81L82 81Q88 81 88 87L88 89Q88 95 82 95L18 95Q12 95 12 89L12 87Q12 81 18 81Z",
            light: { x: 16, y: 0 },
        },
    ],
    gesture: [{ parts: ["tube", "eyepiece"], shift: { x: 2, y: -6 } }],
};
