import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `ice-cream-cone`. */
export const iceCreamConeEmblem: EmblemDrawing = {
    turn: 10,
    center: { x: 50, y: 49.2 },
    parts: [
        { name: "cone", kind: "body", fill: "hue", path: "M23 50H77L54 97Q50 103 46 97Z" },
        { name: "cone", kind: "line", path: "M37 56L58 84M63 56L42 84", width: 4.4 },
        {
            name: "scoop",
            kind: "body",
            fill: "paper",
            path: "M18 47A32 32 0 1 1 82 47Q79 61 69 54Q61 67 50 55Q39 67 31 54Q21 61 18 47Z",
            light: { x: 14, y: 0 },
        },
        {
            name: "cherry",
            kind: "body",
            fill: "hue",
            path: "M41 11a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z",
        },
    ],
    gesture: [{ parts: ["scoop", "cherry"], turn: 9, pivot: { x: 50, y: 56 } }],
};
