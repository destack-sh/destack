import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `wallet`. */
export const walletEmblem: EmblemDrawing = {
    turn: -6,
    center: { x: 50.4, y: 50.6 },
    parts: [
        {
            name: "note",
            kind: "body",
            fill: "paper",
            path: "M20.8 13.4L74.4 6.9Q77.3 6.5 77.7 9.5L81.8 43.2Q82.2 46.2 79.2 46.6L25.6 53.1Q22.7 53.5 22.3 50.5L18.2 16.8Q17.8 13.8 20.8 13.4Z",
        },
        { name: "note", kind: "mark", path: "M42 24a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z" },
        {
            name: "back",
            kind: "body",
            fill: "hue",
            path: "M16 25H80Q89 25 89 34V82Q89 91 80 91H16Q7 91 7 82V34Q7 25 16 25Z",
        },
        {
            name: "front",
            kind: "body",
            fill: "paper",
            path: "M7 41H80Q89 41 89 50V82Q89 91 80 91H16Q7 91 7 82Z",
            light: { x: 17, y: 0 },
        },
        { name: "strap", kind: "body", fill: "hue", path: "M96 56V76H71Q61 76 61 66T71 56Z" },
        { name: "strap", kind: "mark", path: "M68.4 66a4.6 4.6 0 1 1 9.2 0a4.6 4.6 0 1 1 -9.2 0Z" },
    ],
    gesture: [{ parts: ["note"], shift: { x: 0, y: -10 } }],
};
