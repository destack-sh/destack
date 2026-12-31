import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `smartphone`. */
export const smartphoneEmblem: EmblemDrawing = {
    turn: 7,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M34 7H66Q76 7 76 17V83Q76 93 66 93H34Q24 93 24 83V17Q24 7 34 7Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "body",
            kind: "body",
            fill: "hue",
            path: "M35 21H65V69H35Z",
            isFlat: true,
        },
        { name: "tick", kind: "line", path: "M42 45L48.4 52L59 38", width: 6.4 },
        { name: "body", kind: "line", path: "M45 81H55", width: 5.8 },
    ],
    gesture: [{ feel: "swing", turn: 10 }],
};
