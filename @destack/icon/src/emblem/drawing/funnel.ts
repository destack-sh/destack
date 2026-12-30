import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `funnel`. */
export const funnelEmblem: EmblemDrawing = {
    turn: 8,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M12 25L41 60V84Q41 88 44.6 89.6L54 93.4Q59 95 59 90V60L88 25Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M10 23a40 12.5 0 1 1 80 0a40 12.5 0 1 1 -80 0Z",
        },
        {
            name: "body",
            kind: "mark",
            path: "M22 24a28 6 0 1 1 56 0a28 6 0 1 1 -56 0Z",
        },
    ],
    gesture: [{ feel: "swing", turn: 14, pivot: { x: 50, y: 24 } }],
};
