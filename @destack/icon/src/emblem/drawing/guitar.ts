import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `guitar`. */
export const guitarEmblem: EmblemDrawing = {
    turn: 38,
    center: { x: 47.6, y: 46.9 },
    parts: [
        {
            name: "neck",
            kind: "body",
            fill: "hue",
            path: "M45 -6L55 -6Q56 -6 56 -5L56 49Q56 50 55 50L45 50Q44 50 44 49L44 -5Q44 -6 45 -6Z",
        },
        {
            name: "head",
            kind: "body",
            fill: "paper",
            path: "M43 -14L57 -14Q61 -14 61 -10L61 -1Q61 3 57 3L43 3Q39 3 39 -1L39 -10Q39 -14 43 -14Z",
        },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M50 38C63 38 70 45 68 53C67 59 78 63 78 77C78 91 66 99 50 99S22 91 22 77C22 63 33 59 32 53C30 45 37 38 50 38Z",
            light: { x: 13, y: 0 },
        },
        { name: "hole", kind: "mark", path: "M41 63a9 9 0 1 1 18 0a9 9 0 1 1 -18 0Z" },
        {
            name: "bridge",
            kind: "body",
            fill: "hue",
            path: "M40 80L60 80Q62 80 62 82L62 85Q62 87 60 87L40 87Q38 87 38 85L38 82Q38 80 40 80Z",
            isFlat: true,
        },
        { name: "string", kind: "line", path: "M50 2V80", width: 3.6 },
    ],
    gesture: [{ parts: ["string"], shift: { x: 3, y: 0 } }],
};
