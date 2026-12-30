import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `sailboat`. */
export const sailboatEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 51, y: 50 },
    parts: [
        { name: "mast", kind: "rod", path: "M48 2V66", width: 9 },
        {
            name: "sail1",
            kind: "body",
            fill: "paper",
            path: "M54 4Q86 26 90 58H54Z",
            light: { x: 8, y: 0 },
        },
        { name: "sail2", kind: "body", fill: "hue", path: "M42 16Q18 34 11 58H42Z" },
        { name: "hull", kind: "body", fill: "hue", path: "M3 67H97Q91 92 73 92H27Q9 92 3 67Z" },
    ],
    gesture: [{ feel: "pass", shift: { x: -125, y: 0 } }],
};
