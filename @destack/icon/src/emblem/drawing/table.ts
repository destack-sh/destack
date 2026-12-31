import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `table`. */
export const tableEmblem: EmblemDrawing = {
    turn: -4,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "sheet",
            kind: "body",
            fill: "paper",
            path: "M14 12H86Q94 12 94 20V80Q94 88 86 88H14Q6 88 6 80V20Q6 12 14 12Z",
            light: { x: 18, y: 0 },
        },
        { name: "lines", kind: "line", path: "M35 32V88M65 32V88M6 51H94M6 70H94", width: 4.6 },
        {
            name: "header",
            kind: "body",
            fill: "hue",
            path: "M14 12H86Q94 12 94 20V32H6V20Q6 12 14 12Z",
            isFlat: true,
        },
        { name: "cell", kind: "body", fill: "hue", path: "M35 51H65V70H35Z", isFlat: true },
    ],
    gesture: [{ parts: ["cell"], shift: { x: 30, y: 0 } }],
};
