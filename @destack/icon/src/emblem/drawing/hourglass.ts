import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `hourglass`. */
export const hourglassEmblem: EmblemDrawing = {
    turn: 10,
    center: { x: 49.5, y: 50.7 },
    parts: [
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M27 16H73C73 37 57 43 57 51S73 65 73 86H27C27 65 43 59 43 51S27 37 27 16Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "sand",
            kind: "mark",
            path: "M33.8 36.8Q50 42 66.2 36.8C61.8 42.8 57 46.6 57 51H43C43 46.6 38.2 42.8 33.8 36.8Z",
        },
        { name: "sand", kind: "line", path: "M50 50V66", width: 4 },
        { name: "sand", kind: "mark", path: "M33.4 83C36 74 44 74 50 66C54 73 62 74 66.6 83Z" },
        {
            name: "frame",
            kind: "body",
            fill: "hue",
            path: "M22 6L78 6Q82 6 82 10L82 15Q82 19 78 19L22 19Q18 19 18 15L18 10Q18 6 22 6Z",
        },
        {
            name: "frame",
            kind: "body",
            fill: "hue",
            path: "M22 83L78 83Q82 83 82 87L82 92Q82 96 78 96L22 96Q18 96 18 92L18 87Q18 83 22 83Z",
        },
    ],
    gesture: [{ turn: 26, pivot: { x: 50, y: 51 } }],
};
