import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tent`. */
export const tentEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.1, y: 49.9 },
    parts: [
        { name: "poles", kind: "rod", path: "M50 18L42 2M50 18L58 2", width: 8 },
        {
            name: "tent",
            kind: "body",
            fill: "paper",
            path: "M46 13Q50 8 54 13L98 84Q101 90 94 90H6Q-1 90 2 84Z",
            light: { x: 15, y: 0 },
        },
        { name: "door", kind: "body", fill: "hue", path: "M50 36L73 90H27Z", isFlat: true },
        { name: "flap", kind: "body", fill: "paper", path: "M50 36L27 90H13Z", isFlat: true },
    ],
    gesture: [{ parts: ["flap"], shift: { x: -6, y: 0 } }],
};
