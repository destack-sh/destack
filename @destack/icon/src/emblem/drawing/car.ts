import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `car`. */
export const carEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.3, y: 55.8 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M3 64Q3 50 17 47Q26 17 50 17T81 47Q97 50 97 64V74Q97 79 91 79H9Q3 79 3 74Z",
            light: { x: 19, y: 0 },
        },
        {
            name: "windows",
            kind: "body",
            fill: "paper",
            path: "M29 46Q34 29 46 28V46Z",
            isFlat: true,
        },
        {
            name: "windows",
            kind: "body",
            fill: "paper",
            path: "M55 28Q65 30 70 46H55Z",
            isFlat: true,
        },
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M12 78a14 14 0 1 1 28 0a14 14 0 1 1 -28 0Z",
        },
        {
            name: "wheels",
            kind: "body",
            fill: "paper",
            path: "M60 78a14 14 0 1 1 28 0a14 14 0 1 1 -28 0Z",
        },
        {
            name: "wheels",
            kind: "mark",
            path: "M21 78a5 5 0 1 1 10 0a5 5 0 1 1 -10 0ZM69 78a5 5 0 1 1 10 0a5 5 0 1 1 -10 0Z",
        },
    ],
    gesture: [{ feel: "pass", shift: { x: 125, y: 0 } }],
};
