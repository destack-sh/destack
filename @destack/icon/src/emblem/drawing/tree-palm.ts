import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `tree-palm`. */
export const treePalmEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "trunk",
            kind: "body",
            fill: "paper",
            path: "M44 84Q56 60 47 33L58 30Q71 58 60 84Z",
        },
        {
            name: "trunk",
            kind: "line",
            path: "M53 46L61 43M55 58L64 56M53 70L63 69",
            width: 5,
        },
        {
            name: "island",
            kind: "body",
            fill: "paper",
            path: "M8 96Q16 77 50 77T92 96Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "crown",
            kind: "body",
            fill: "hue",
            path: "M51 27C44 12 31 4 17 7Q23 11 24 17C12 20 4 32 6 47Q14 39 22 40Q24 47 22 55C34 52 45 43 51 33C57 43 70 53 83 53Q80 46 82 39Q90 38 97 44C97 30 89 20 77 17Q77 11 83 5C69 3 57 12 51 27Z",
            light: { x: 10, y: 6 },
        },
    ],
    gesture: [{ parts: ["crown"], turn: 7, pivot: { x: 52, y: 84 } }],
};
