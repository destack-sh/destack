import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `popcorn`. */
export const popcornEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 49.9 },
    parts: [
        {
            name: "corn",
            kind: "body",
            fill: "paper",
            path: "M17 46C3 40 5 22 20 22C19 7 38 1 47 11C56 0 77 5 75 20C93 18 98 38 83 46Z",
            light: { x: 18, y: 0 },
        },
        { name: "corn", kind: "line", path: "M32 24Q38 18 44 24M58 28Q64 22 69 28", width: 5 },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M13 42H87L78 95H22Z",
            light: { x: 16, y: 0 },
        },
        { name: "stripes", kind: "body", fill: "hue", path: "M26 42H41L43 95H32Z", isFlat: true },
        { name: "stripes", kind: "body", fill: "hue", path: "M59 42H74L68 95H57Z", isFlat: true },
    ],
    gesture: [{ parts: ["corn"], shift: { x: 0, y: -6 } }],
};
