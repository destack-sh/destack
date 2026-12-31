import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `compass`. */
export const compassEmblem: EmblemDrawing = {
    turn: 10,
    center: { x: 49, y: 48.9 },
    parts: [
        {
            name: "crown",
            kind: "body",
            fill: "hue",
            path: "M44 0L56 0Q61 0 61 5L61 11Q61 16 56 16L44 16Q39 16 39 11L39 5Q39 0 44 0Z",
        },
        {
            name: "case",
            kind: "body",
            fill: "hue",
            path: "M9 54a41 41 0 1 1 82 0a41 41 0 1 1 -82 0Z",
            light: { x: 16, y: 7 },
        },
        {
            name: "face",
            kind: "body",
            fill: "paper",
            path: "M21 54a29 29 0 1 1 58 0a29 29 0 1 1 -58 0Z",
            isFlat: true,
        },
        { name: "needle", kind: "mark", path: "M33 73L42 48L58 60Z" },
        { name: "needle", kind: "body", fill: "hue", path: "M67 35L58 60L42 48Z", isFlat: true },
    ],
    gesture: [{ feel: "swing", parts: ["needle"], turn: 65, pivot: { x: 50, y: 54 } }],
};
