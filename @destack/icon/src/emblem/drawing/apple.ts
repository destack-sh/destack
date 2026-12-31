import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `apple`. */
export const appleEmblem: EmblemDrawing = {
    turn: 5,
    center: { x: 50.8, y: 46.6 },
    parts: [
        { name: "stem", kind: "rod", path: "M50 24Q48 10 57 0", width: 8 },
        { name: "leaf", kind: "body", fill: "paper", path: "M59 13Q64 -5 88 -1Q82 20 59 13Z" },
        {
            name: "skin",
            kind: "body",
            fill: "hue",
            path: "M50 24C57 14 76 13 87 24C99 37 95 63 82 81C74 93 63 98 50 91C37 98 26 93 18 81C5 63 1 37 13 24C24 13 43 14 50 24Z",
        },
        {
            name: "flesh",
            kind: "body",
            fill: "paper",
            path: "M50 36C58 27 71 26 78 34C86 45 81 63 73 74C67 83 59 85 50 79C41 85 33 83 27 74C19 63 14 45 22 34C29 26 42 27 50 36Z",
            light: { x: 14, y: 0 },
            isFlat: true,
        },
        {
            name: "seeds",
            kind: "mark",
            path: "M43 48Q50 58 43 66Q33 58 43 48ZM57 48Q50 58 57 66Q67 58 57 48Z",
        },
    ],
    gesture: [{ parts: ["leaf"], turn: -20, pivot: { x: 58, y: 13 } }],
};
