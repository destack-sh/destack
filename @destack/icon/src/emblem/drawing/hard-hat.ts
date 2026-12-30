import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `hard-hat`. */
export const hardHatEmblem: EmblemDrawing = {
    turn: -8,
    center: { x: 50.9, y: 51.2 },
    parts: [
        {
            name: "shell",
            kind: "body",
            fill: "paper",
            path: "M14 66C14 38 29 22 50 22S86 38 86 66Z",
            light: { x: 11, y: 0 },
        },
        {
            name: "ridge",
            kind: "body",
            fill: "hue",
            path: "M39 66V21Q39 14 46 14H54Q61 14 61 21V66Z",
        },
        {
            name: "brim",
            kind: "body",
            fill: "hue",
            path: "M12 62L88 62Q96 62 96 70L96 71Q96 79 88 79L12 79Q4 79 4 71L4 70Q4 62 12 62Z",
        },
    ],
    gesture: [{ turn: -8, pivot: { x: 50, y: 78 }, shift: { x: 0, y: -9 } }],
};
