import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `backpack`. */
export const backpackEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.2 },
    parts: [
        { name: "loop", kind: "rod", path: "M37 14Q37 2 50 2T63 14", width: 9 },
        {
            name: "sides",
            kind: "body",
            fill: "hue",
            path: "M13 50L87 50Q95 50 95 58L95 77Q95 85 87 85L13 85Q5 85 5 77L5 58Q5 50 13 50Z",
        },
        {
            name: "bag",
            kind: "body",
            fill: "paper",
            path: "M15 46Q15 11 50 11T85 46V83Q85 95 73 95H27Q15 95 15 83Z",
            light: { x: 15, y: 0 },
        },
        {
            name: "pocket",
            kind: "body",
            fill: "hue",
            path: "M34 56L63 56Q70 56 70 63L70 77Q70 84 63 84L34 84Q27 84 27 77L27 63Q27 56 34 56Z",
            isFlat: true,
        },
        { name: "zip", kind: "line", path: "M38 66H59M31 40H66", width: 5.4 },
    ],
    gesture: [{ shift: { x: 0, y: -9 } }],
};
