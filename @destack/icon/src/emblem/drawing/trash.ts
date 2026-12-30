import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `trash`. */
export const trashEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 48.3, y: 49.3 },
    parts: [
        {
            name: "can",
            kind: "body",
            fill: "paper",
            path: "M21 36H77L73 87Q72.4 94 65.4 94H32.6Q25.6 94 25 87Z",
            light: { x: 11, y: 0 },
        },
        { name: "can", kind: "line", path: "M40 50L41.6 79M58 50L56.4 79", width: 5.8 },
        { name: "lid", kind: "rod", path: "M42 17L44 9L60 13L58 21", width: 8 },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M19.5 11L81.9 25.4Q86.7 26.5 85.6 31.4L84.5 36.3Q83.4 41.1 78.5 40L16.1 25.6Q11.3 24.5 12.4 19.6L13.5 14.7Q14.6 9.9 19.5 11Z",
        },
    ],
    gesture: [{ parts: ["lid"], turn: -13, pivot: { x: 14, y: 26 }, shift: { x: 0, y: -1 } }],
};
