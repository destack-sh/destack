import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `shapes`. */
export const shapesEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 48.8, y: 55.2 },
    parts: [
        {
            name: "square",
            kind: "body",
            fill: "paper",
            path: "M14 53L43 53Q47 53 47 57L47 86Q47 90 43 90L14 90Q10 90 10 86L10 57Q10 53 14 53Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "square",
            kind: "line",
            path: "M19.4 71.6a8 8 0 1 1 16 0a8 8 0 1 1 -16 0Z",
            width: 5,
        },
        {
            name: "ball",
            kind: "body",
            fill: "hue",
            path: "M52.99999999999999 71.4a18.6 18.6 0 1 1 37.2 0a18.6 18.6 0 1 1 -37.2 0Z",
        },
        {
            name: "triangle",
            kind: "body",
            fill: "paper",
            path: "M28.6 47.4L49.4 11.6Q51 9 52.6 11.6L73.4 47.4Z",
            light: { x: 11, y: 0 },
        },
    ],
    gesture: [
        { parts: ["triangle"], shift: { x: 0, y: -9 } },
        { parts: ["ball"], shift: { x: 6, y: 0 } },
    ],
};
