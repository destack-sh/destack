import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bookmark`. */
export const bookmarkEmblem: EmblemDrawing = {
    turn: -6,
    center: { x: 49, y: 49.4 },
    parts: [
        { name: "pages", kind: "body", fill: "paper", path: "M22 74H86V93H22Q12 93 12 83T22 74Z" },
        { name: "pages", kind: "line", path: "M28 84H80", width: 4.4, isDetail: true },
        {
            name: "cover",
            kind: "body",
            fill: "hue",
            path: "M22 7H86V74H22Q12 74 12 84V17Q12 7 22 7Z",
            light: { x: 16, y: 0 },
        },
        { name: "ribbon", kind: "body", fill: "paper", path: "M52 7H72V60L62 50L52 60Z" },
    ],
    gesture: [{ parts: ["ribbon"], shift: { x: 0, y: 9 } }],
};
