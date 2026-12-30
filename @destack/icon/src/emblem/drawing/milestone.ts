import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `milestone`. */
export const milestoneEmblem: EmblemDrawing = {
    turn: -3,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "post",
            kind: "body",
            fill: "paper",
            path: "M43 12Q43 6 50 6T57 12V92H43Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "upper",
            kind: "body",
            fill: "hue",
            path: "M20 18H74L90 30L74 42H20Q16 42 16 38V22Q16 18 20 18Z",
        },
        { name: "upper", kind: "line", path: "M30 30H60", width: 5.4 },
        {
            name: "lower",
            kind: "body",
            fill: "paper",
            path: "M80 50H30L14 61.5L30 73H80Q84 73 84 69V54Q84 50 80 50Z",
            light: { x: 11, y: 0 },
        },
        { name: "lower", kind: "line", path: "M38 61.5H60", width: 5.4 },
    ],
    gesture: [
        { parts: ["upper"], turn: 8, pivot: { x: 50, y: 30 } },
        { parts: ["lower"], turn: -8, pivot: { x: 50, y: 61 } },
    ],
};
