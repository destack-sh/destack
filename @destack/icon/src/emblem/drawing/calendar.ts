import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `calendar`. */
export const calendarEmblem: EmblemDrawing = {
    turn: 4,
    center: { x: 50.1, y: 50.7 },
    parts: [
        {
            name: "under",
            kind: "body",
            fill: "paper",
            path: "M24.4 24L75.4 22.8Q83.6 22.8 83.8 31L85 77.4Q85 85.4 77 85.6L26 86.8Q17.8 86.8 17.6 78.6L16.4 32.2Q16.4 24.2 24.4 24Z",
        },
        {
            name: "page",
            kind: "body",
            fill: "paper",
            path: "M16.8 38L84.1 36.4L85 77.4Q85 85.4 77 85.6L26 86.6Q17.8 86.6 17.6 78.4Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "page",
            kind: "body",
            fill: "paper",
            path: "M84.7 66L66.4 85.6L66 72Q66 66.4 71.6 66.3Z",
            isFlat: true,
            isDetail: true,
        },
        {
            name: "page",
            kind: "line",
            path: "M29.4 54.4Q33 50.6 37.6 51.6Q43.4 53.4 40.6 59.4Q39 62.4 35 62.6Q43 63 42.6 69.6Q41.4 77 34.8 76.6Q30 76 28.4 71.8",
            width: 5.6,
        },
        {
            name: "page",
            kind: "line",
            path: "M55.6 51.4C48.4 51.6 48.4 76.4 55.8 76.2S63 51.2 55.6 51.4Z",
            width: 5.6,
        },
        {
            name: "head",
            kind: "body",
            fill: "band",
            path: "M24.4 24L75.4 22.8Q83.6 22.8 83.8 31L84.1 42L16.7 43.6L16.4 32.2Q16.4 24.2 24.4 24Z",
        },
        { name: "rings", kind: "rod", path: "M34.4 16.6V30.4M66 15.8V29.6", width: 8 },
    ],
    gesture: [{ parts: ["page"], turn: -11, pivot: { x: 50, y: 20 } }],
};
