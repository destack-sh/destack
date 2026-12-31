import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `fish`. */
export const fishEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.4 },
    parts: [
        {
            name: "bowl",
            kind: "body",
            fill: "paper",
            path: "M28 14H72Q95 30 95 57C95 80 77 94 50 94S5 80 5 57Q5 30 28 14Z",
            light: { x: 19, y: 0 },
        },
        { name: "water", kind: "line", path: "M17 41Q27 35 37 41T57 41T80 41", width: 5 },
        {
            name: "fish",
            kind: "body",
            fill: "hue",
            path: "M22 66Q38 47 58 62L74 51V81L58 70Q38 85 22 66Z",
            isFlat: true,
        },
        { name: "eye", kind: "mark", path: "M31.6 64a3.4 3.4 0 1 1 6.8 0a3.4 3.4 0 1 1 -6.8 0Z" },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M27 5L73 5Q78 5 78 10L78 13Q78 18 73 18L27 18Q22 18 22 13L22 10Q22 5 27 5Z",
        },
    ],
    gesture: [{ parts: ["fish", "eye"], shift: { x: -8, y: 0 } }],
};
