import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `gauge`. */
export const gaugeEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 52 },
    parts: [
        {
            name: "dial",
            kind: "body",
            fill: "paper",
            path: "M5 62A45 45 0 0 1 95 62V74Q95 83 86 83H14Q5 83 5 74Z",
            light: { x: 18, y: 8 },
        },
        {
            name: "zone",
            kind: "body",
            fill: "hue",
            path: "M68.5 30A37 37 0 0 1 84.8 49.300L71.6 54.100A23 23 0 0 0 61.5 42.100Z",
            isFlat: true,
        },
        {
            name: "ticks",
            kind: "line",
            path: "M14 62H21M21.7 38.200L27 42.700M43.6 25.600L44.8 32.4",
            width: 4.6,
        },
        { name: "needle", kind: "line", path: "M50 64L33 41", width: 6 },
        {
            name: "needle",
            kind: "mark",
            path: "M43.5 64a6.5 6.5 0 1 1 13.0 0a6.5 6.5 0 1 1 -13.0 0Z",
        },
    ],
    gesture: [{ feel: "swing", parts: ["needle"], turn: 62, pivot: { x: 50, y: 64 } }],
};
