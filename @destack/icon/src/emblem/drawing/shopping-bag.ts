import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `shopping-bag`. */
export const shoppingBagEmblem: EmblemDrawing = {
    turn: 6,
    center: { x: 47.7, y: 53.2 },
    parts: [
        { name: "handle", kind: "rod", path: "M35 37V24Q35 9 50 9T65 24V37", width: 8 },
        {
            name: "bag",
            kind: "body",
            fill: "paper",
            path: "M19 30H81L88 85Q89 93 81 93H19Q11 93 12 85Z",
            light: { x: 16, y: 0 },
        },
        { name: "smile", kind: "line", path: "M34 48Q35 68 50 68T65 48", width: 6.6 },
    ],
    gesture: [{ feel: "swing", turn: 11, pivot: { x: 50, y: 10 } }],
};
