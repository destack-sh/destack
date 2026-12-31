import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bell`. */
export const bellEmblem: EmblemDrawing = {
    turn: 17,
    center: { x: 48.6, y: 51.8 },
    parts: [
        {
            name: "clapper",
            kind: "body",
            fill: "hue",
            path: "M28 82a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M43.6 17a6.4 6.4 0 1 1 12.8 0a6.4 6.4 0 1 1 -12.8 0Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M50 19C32 19 26 32 26 47C26 62 20.6 66.4 15 73.6Q12.4 79.4 19 79.4H81Q87.6 79.4 85 73.6C79.4 66.4 74 62 74 47C74 32 68 19 50 19Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "sound",
            kind: "line",
            path: "M9 28Q5 39 8 50M91 28Q95 39 92 50",
            width: 6,
            isLoose: true,
            isDetail: true,
        },
    ],
    gesture: [
        { feel: "swing", parts: ["body"], turn: -15, pivot: { x: 50, y: 14 } },
        { feel: "swing", parts: ["clapper"], turn: -17, pivot: { x: 50, y: 14 } },
    ],
};
