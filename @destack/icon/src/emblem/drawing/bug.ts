import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bug`. */
export const bugEmblem: EmblemDrawing = {
    turn: 6,
    center: { x: 48.6, y: 51.1 },
    parts: [
        {
            name: "jar",
            kind: "body",
            fill: "paper",
            path: "M29 24H71Q71 31 77 35Q82 39 82 47V84Q82 94 72 94H28Q18 94 18 84V47Q18 39 23 35Q29 31 29 24Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M28 7L72 7Q77 7 77 12L77 20Q77 25 72 25L28 25Q23 25 23 20L23 12Q23 7 28 7Z",
        },
        {
            name: "legs",
            kind: "line",
            path: "M32 54L38 59M29 67H37M32 80L38 74M64 54L58 59M67 67H59M64 80L58 74",
            width: 4.6,
        },
        { name: "head", kind: "mark", path: "M40.5 50a7.5 7.5 0 1 1 15 0a7.5 7.5 0 1 1 -15 0Z" },
        {
            name: "beetle",
            kind: "body",
            fill: "hue",
            path: "M48 51C60 51 61 62 60 69C59 79 54 83 48 83S37 79 36 69C35 62 36 51 48 51Z",
            isFlat: true,
        },
        { name: "beetle", kind: "line", path: "M48 53V81", width: 4.4 },
    ],
    gesture: [
        { parts: ["legs", "head", "beetle"], shift: { x: 0, y: -11 } },
        { parts: ["lid"], shift: { x: 0, y: -4 } },
    ],
};
