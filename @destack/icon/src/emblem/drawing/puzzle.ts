import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `puzzle`. */
export const puzzleEmblem: EmblemDrawing = {
    turn: 9,
    center: { x: 50.6, y: 55.9 },
    parts: [
        {
            name: "piece",
            kind: "body",
            fill: "hue",
            path: "M9 34H34C28 23 34 10 45 10S62 23 56 34H74Q79 34 79 39V52C90 46 101 53 101 64S90 82 79 76V89Q79 94 74 94H14Q9 94 9 89V76C20 81 29 74 29 64S20 47 9 52Z",
            light: { x: 19, y: 0 },
        },
    ],
    gesture: [{ shift: { x: -9, y: 0 } }],
};
