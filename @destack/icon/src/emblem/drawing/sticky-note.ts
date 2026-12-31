import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `sticky-note`. */
export const stickyNoteEmblem: EmblemDrawing = {
    turn: -8,
    center: { x: 48.6, y: 49.4 },
    parts: [
        {
            name: "note",
            kind: "body",
            fill: "paper",
            path: "M14 14Q48 18 86 12Q83 40 87 65L64 88Q38 85 13 88Q17 50 14 14Z",
            light: { x: 16, y: 0 },
        },
        { name: "fold", kind: "body", fill: "hue", path: "M87 65Q74 63 65 66Q67 76 64 88Z" },
        {
            name: "cat",
            kind: "mark",
            path: "M27 42L27 24L38 32Q46 29 54 31L64 21L66 40Q70 62 47 64Q26 63 27 42Z",
        },
        {
            name: "cat",
            kind: "body",
            fill: "paper",
            path: "M33.7 45a4.8 4.8 0 1 1 9.6 0a4.8 4.8 0 1 1 -9.6 0Z",
            isFlat: true,
        },
        {
            name: "cat",
            kind: "body",
            fill: "paper",
            path: "M50.2 44a4.8 4.8 0 1 1 9.6 0a4.8 4.8 0 1 1 -9.6 0Z",
            isFlat: true,
        },
    ],
    gesture: [{ feel: "swing", turn: 12, pivot: { x: 50, y: 12 } }],
};
