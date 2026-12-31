import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `jar`. */
export const jarEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 50.3, y: 51.4 },
    parts: [
        {
            name: "jar",
            kind: "body",
            fill: "paper",
            path: "M29 25H71Q71 32 77 36Q82 40 82 48V84Q82 94 72 94H28Q18 94 18 84V48Q18 40 23 36Q29 32 29 25Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "coins",
            kind: "body",
            fill: "hue",
            path: "M23 80a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
            isFlat: true,
        },
        {
            name: "coins",
            kind: "body",
            fill: "hue",
            path: "M52 80a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
            isFlat: true,
        },
        {
            name: "coins",
            kind: "body",
            fill: "hue",
            path: "M38 63a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z",
            isFlat: true,
        },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M28 8L72 8Q77 8 77 13L77 21Q77 26 72 26L28 26Q23 26 23 21L23 13Q23 8 28 8Z",
        },
        {
            name: "slot",
            kind: "mark",
            path: "M41 14L59 14Q62 14 62 17L62 17Q62 20 59 20L41 20Q38 20 38 17L38 17Q38 14 41 14Z",
        },
    ],
    gesture: [
        { parts: ["coins"], shift: { x: 0, y: -9 } },
        { parts: ["lid", "slot"], shift: { x: 0, y: -4 } },
    ],
};
