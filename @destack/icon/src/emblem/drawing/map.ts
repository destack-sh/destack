import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `map`. */
export const mapEmblem: EmblemDrawing = {
    turn: -5,
    center: { x: 49.8, y: 52.1 },
    parts: [
        {
            name: "sheet",
            kind: "body",
            fill: "paper",
            path: "M10 22L24 17L37 23L52 17L66 23L79 17L91 23L88 38L92 52L88 66L91 82L77 88L63 82L49 88L35 82L22 88L9 82L12 67L8 52L12 37Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "route",
            kind: "line",
            path: "M23 71Q25 63 32 62M41 58Q47 53 44 46M46 37Q51 31 58 34",
            width: 5.4,
        },
        { name: "cross", kind: "line", path: "M64 47L80 63M80 47L64 63", width: 8.6 },
    ],
    gesture: [{ feel: "swing", parts: ["cross"], turn: 45, pivot: { x: 72, y: 55 } }],
};
