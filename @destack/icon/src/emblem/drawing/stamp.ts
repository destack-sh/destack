import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `stamp`. */
export const stampEmblem: EmblemDrawing = {
    turn: 9,
    center: { x: 47.1, y: 49.6 },
    parts: [
        {
            name: "knob",
            kind: "body",
            fill: "paper",
            path: "M50 5C64 5 71 14 69 25C67 35 60 38 60 48V56H40V48C40 38 33 35 31 25C29 14 36 5 50 5Z",
            light: { x: 9, y: 0 },
        },
        {
            name: "block",
            kind: "body",
            fill: "hue",
            path: "M19 53L81 53Q86 53 86 58L86 70Q86 75 81 75L19 75Q14 75 14 70L14 58Q14 53 19 53Z",
        },
        {
            name: "rubber",
            kind: "mark",
            path: "M21 74L79 74Q81 74 81 76L81 81Q81 83 79 83L21 83Q19 83 19 81L19 76Q19 74 21 74Z",
        },
        { name: "ink", kind: "line", path: "M15 94H72", width: 6.4, isLoose: true },
    ],
    gesture: [{ parts: ["knob", "block", "rubber"], shift: { x: 0, y: -8 } }],
};
