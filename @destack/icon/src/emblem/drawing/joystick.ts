import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `joystick`. */
export const joystickEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 53 },
    parts: [
        { name: "stick", kind: "rod", path: "M50 62V26", width: 13 },
        {
            name: "ball",
            kind: "body",
            fill: "hue",
            path: "M32 19a18 18 0 1 1 36 0a18 18 0 1 1 -36 0Z",
            light: { x: 8, y: 5 },
        },
        {
            name: "collar",
            kind: "body",
            fill: "hue",
            path: "M39 51L61 51Q67 51 67 57L67 59Q67 65 61 65L39 65Q33 65 33 59L33 57Q33 51 39 51Z",
        },
        {
            name: "base",
            kind: "body",
            fill: "paper",
            path: "M19 60H81Q87 60 88 65L94 87Q96 94 88 94H12Q4 94 6 87L12 65Q13 60 19 60Z",
            light: { x: 18, y: 0 },
        },
        { name: "button", kind: "mark", path: "M67 77a6 6 0 1 1 12 0a6 6 0 1 1 -12 0Z" },
    ],
    gesture: [{ parts: ["stick", "ball"], turn: 17, pivot: { x: 50, y: 60 } }],
};
