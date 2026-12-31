import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `piano`. */
export const pianoEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 51.6 },
    parts: [
        { name: "legs", kind: "rod", path: "M18 80V94M82 80V94", width: 9 },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M14 10H86Q94 10 94 18V50H6V18Q6 10 14 10Z",
        },
        {
            name: "keys",
            kind: "body",
            fill: "paper",
            path: "M10 42L90 42Q94 42 94 46L94 80Q94 84 90 84L10 84Q6 84 6 80L6 46Q6 42 10 42Z",
            light: { x: 0, y: 10 },
        },
        {
            name: "keys",
            kind: "line",
            path: "M23.600 66V80M41.200 66V80M58.800 66V80M76.400 66V80",
            width: 4.4,
        },
        {
            name: "keys",
            kind: "mark",
            path: "M20 44L27 44Q29 44 29 46L29 65Q29 67 27 67L20 67Q18 67 18 65L18 46Q18 44 20 44ZM38 44L45 44Q47 44 47 46L47 65Q47 67 45 67L38 67Q36 67 36 65L36 46Q36 44 38 44ZM56 44L63 44Q65 44 65 46L65 65Q65 67 63 67L56 67Q54 67 54 65L54 46Q54 44 56 44ZM73 44L80 44Q82 44 82 46L82 65Q82 67 80 67L73 67Q71 67 71 65L71 46Q71 44 73 44Z",
        },
    ],
    gesture: [{ parts: ["keys"], shift: { x: 0, y: 5 } }],
};
