import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `luggage`. */
export const luggageEmblem: EmblemDrawing = {
    turn: 7,
    center: { x: 48.9, y: 47.2 },
    parts: [
        { name: "handle", kind: "rod", path: "M37 22V4H63V22", width: 9 },
        {
            name: "wheels",
            kind: "mark",
            path: "M23 93a6 6 0 1 1 12 0a6 6 0 1 1 -12 0ZM65 93a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z",
        },
        {
            name: "case",
            kind: "body",
            fill: "paper",
            path: "M22 20L78 20Q87 20 87 29L87 81Q87 90 78 90L22 90Q13 90 13 81L13 29Q13 20 22 20Z",
            light: { x: 16, y: 0 },
        },
        {
            name: "straps",
            kind: "body",
            fill: "hue",
            path: "M27 20L39 20Q39 20 39 20L39 90Q39 90 39 90L27 90Q27 90 27 90L27 20Q27 20 27 20Z",
            isFlat: true,
        },
        {
            name: "straps",
            kind: "body",
            fill: "hue",
            path: "M59 20L71 20Q71 20 71 20L71 90Q71 90 71 90L59 90Q59 90 59 90L59 20Q59 20 59 20Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "swing", turn: 12, pivot: { x: 71, y: 94 } }],
};
