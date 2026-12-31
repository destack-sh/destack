import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `chart-column`. */
export const chartColumnEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 51 },
    parts: [
        {
            name: "low",
            kind: "body",
            fill: "paper",
            path: "M11 92V58Q11 53 16 53H27Q32 53 32 58V92Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "middle",
            kind: "body",
            fill: "paper",
            path: "M39.5 92V39Q39.5 34 44.5 34H55.500Q60.5 34 60.5 39V92Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "high",
            kind: "body",
            fill: "hue",
            path: "M68 92V15Q68 10 73 10H84Q89 10 89 15V92Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "floor",
            kind: "body",
            fill: "hue",
            path: "M8 84H92Q97 84 97 89V90Q97 95 92 95H8Q3 95 3 90V89Q3 84 8 84Z",
        },
    ],
    gesture: [
        { parts: ["low"], shift: { x: 0, y: -5 } },
        { parts: ["middle"], shift: { x: 0, y: -5 } },
        { parts: ["high"], shift: { x: 0, y: -5 } },
    ],
};
