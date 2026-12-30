import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `database`. */
export const databaseEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 50.1 },
    parts: [
        {
            name: "drum",
            kind: "body",
            fill: "paper",
            path: "M12 22V79A38 14 0 0 0 88 79V22Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "bands",
            kind: "line",
            path: "M12 42A38 14 0 0 0 88 42M12 61A38 14 0 0 0 88 61",
            width: 5,
        },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M12 22A38 14 0 0 1 88 22A38 14 0 0 1 12 22Z",
        },
    ],
    gesture: [{ parts: ["lid"], shift: { x: 0, y: -7 } }],
};
