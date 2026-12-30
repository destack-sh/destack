import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `dumbbell`. */
export const dumbbellEmblem: EmblemDrawing = {
    turn: -24,
    center: { x: 49.8, y: 49.5 },
    parts: [
        { name: "bar", kind: "rod", path: "M8 50H92", width: 12 },
        {
            name: "plates",
            kind: "body",
            fill: "hue",
            path: "M4 32L9 32Q14 32 14 37L14 63Q14 68 9 68L4 68Q-1 68 -1 63L-1 37Q-1 32 4 32Z",
        },
        {
            name: "plates",
            kind: "body",
            fill: "hue",
            path: "M91 32L96 32Q101 32 101 37L101 63Q101 68 96 68L91 68Q86 68 86 63L86 37Q86 32 91 32Z",
        },
        {
            name: "plates",
            kind: "body",
            fill: "paper",
            path: "M19 20L27 20Q33 20 33 26L33 74Q33 80 27 80L19 80Q13 80 13 74L13 26Q13 20 19 20Z",
            light: { x: 6, y: 0 },
        },
        {
            name: "plates",
            kind: "body",
            fill: "paper",
            path: "M73 20L81 20Q87 20 87 26L87 74Q87 80 81 80L73 80Q67 80 67 74L67 26Q67 20 73 20Z",
            light: { x: 6, y: 0 },
        },
    ],
    gesture: [{ shift: { x: 0, y: -10 } }],
};
