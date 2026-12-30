import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `bed`. */
export const bedEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 51.4 },
    parts: [
        { name: "legs", kind: "rod", path: "M13 82V95M87 82V95", width: 10 },
        { name: "board", kind: "body", fill: "hue", path: "M9 58V22Q9 6 26 6H74Q91 6 91 22V58Z" },
        {
            name: "pillow",
            kind: "body",
            fill: "paper",
            path: "M27 25L38 25Q48 25 48 35L48 41Q48 51 38 51L27 51Q17 51 17 41L17 35Q17 25 27 25Z",
        },
        {
            name: "pillow",
            kind: "body",
            fill: "paper",
            path: "M62 25L73 25Q83 25 83 35L83 41Q83 51 73 51L62 51Q52 51 52 41L52 35Q52 25 62 25Z",
        },
        {
            name: "blanket",
            kind: "body",
            fill: "hue",
            path: "M4 56H96V80Q96 88 88 88H12Q4 88 4 80Z",
            light: { x: 12, y: 0 },
        },
        {
            name: "fold",
            kind: "body",
            fill: "paper",
            path: "M11 45L89 45Q96 45 96 52L96 55Q96 62 89 62L11 62Q4 62 4 55L4 52Q4 45 11 45Z",
        },
    ],
    gesture: [{ parts: ["pillow"], shift: { x: 0, y: -6 } }],
};
