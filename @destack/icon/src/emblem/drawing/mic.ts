import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `mic`. */
export const micEmblem: EmblemDrawing = {
    turn: 8,
    center: { x: 50.1, y: 50.7 },
    parts: [
        { name: "yoke", kind: "rod", path: "M19 40V44A31 31 0 0 0 81 44V40M50 76V88", width: 9 },
        {
            name: "foot",
            kind: "body",
            fill: "hue",
            path: "M31 85L69 85Q74 85 74 90L74 91Q74 96 69 96L31 96Q26 96 26 91L26 90Q26 85 31 85Z",
        },
        {
            name: "head",
            kind: "body",
            fill: "paper",
            path: "M50 3L50 3Q70 3 70 23L70 43Q70 63 50 63L50 63Q30 63 30 43L30 23Q30 3 50 3Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M30 34H70V43A20 20 0 0 1 30 43Z",
            isFlat: true,
        },
        { name: "grille", kind: "line", path: "M38 18H53M38 26H53", width: 4.6 },
    ],
    gesture: [{ feel: "swing", turn: -13, pivot: { x: 50, y: 94 } }],
};
