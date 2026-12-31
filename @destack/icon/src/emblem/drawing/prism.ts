import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `prism`. */
export const prismEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 54.3 },
    parts: [
        { name: "ray", kind: "rod", path: "M2 62L34 50", width: 8 },
        { name: "colors", kind: "body", fill: "hue", path: "M56 38L100 44V56L60 48Z" },
        { name: "colors", kind: "body", fill: "paper", path: "M58 46L100 56V68L62 56Z" },
        { name: "colors", kind: "body", fill: "hue", path: "M62 54L100 68V80L64 64Z" },
        {
            name: "glass",
            kind: "body",
            fill: "paper",
            path: "M43 17Q47 11 51 17L79 78Q82 86 74 86H20Q12 86 15 78Z",
            light: { x: 14, y: 0 },
        },
        { name: "glass", kind: "line", path: "M34 56L43 38", width: 5 },
    ],
    gesture: [{ parts: ["ray"], shift: { x: 6, y: -3 } }],
};
