import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `computer`. */
export const computerEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.7, y: 49.8 },
    parts: [
        { name: "body", kind: "body", fill: "hue", path: "M22 78H78V90H22Z" },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M23 11H77Q84 11 84 18V79H16V18Q16 11 23 11Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M28 21.6H70Q73 21.6 73 24.6V52.6Q73 55.6 70 55.6H28Q25 55.6 25 52.6V24.6Q25 21.6 28 21.6Z",
        },
        { name: "body", kind: "line", path: "M41.4 31.4V36.6M56.6 31.4V36.6", width: 4.8 },
        { name: "body", kind: "line", path: "M40.4 44.4Q49 50 57.6 44.4", width: 4.4 },
        { name: "body", kind: "line", path: "M52 67.6H70", width: 5 },
    ],
    gesture: [{ turn: -8, pivot: { x: 50, y: 92 }, shift: { x: 0, y: -5 } }],
};
