import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `plug`. */
export const plugEmblem: EmblemDrawing = {
    turn: 18,
    center: { x: 50.7, y: 49.4 },
    parts: [
        { name: "body", kind: "rod", path: "M37.8 5.6V31.8M62 5.6V31.8M49.9 82V102.5", width: 8 },
        {
            name: "body",
            kind: "body",
            fill: "paper",
            path: "M21.4 30.7H78.4V50.1Q78.4 73.6 58.3 76.3V86.6H41.5V76.3Q21.4 73.6 21.4 50.1Z",
            light: { x: 11, y: 0 },
        },
        { name: "body", kind: "line", path: "M35.1 46.2H64.7", width: 5 },
    ],
    gesture: [{ shift: { x: 0, y: -10 } }],
};
