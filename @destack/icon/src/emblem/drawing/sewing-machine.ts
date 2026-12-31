import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `sewing-machine`. */
export const sewingMachineEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.2, y: 50.5 },
    parts: [
        {
            name: "spool",
            kind: "body",
            fill: "hue",
            path: "M33 4L45 4Q48 4 48 7L48 21Q48 24 45 24L33 24Q30 24 30 21L30 7Q30 4 33 4Z",
        },
        {
            name: "wheel",
            kind: "body",
            fill: "hue",
            path: "M90 28L94 28Q98 28 98 32L98 50Q98 54 94 54L90 54Q86 54 86 50L86 32Q86 28 90 28Z",
        },
        {
            name: "arm",
            kind: "body",
            fill: "paper",
            path: "M18 18H78Q90 18 90 30V78H66V50H36V60H16Q10 60 10 54V26Q10 18 18 18Z",
            light: { x: 17, y: 0 },
        },
        { name: "needle", kind: "line", path: "M23 60V73", width: 5 },
        {
            name: "base",
            kind: "body",
            fill: "hue",
            path: "M8 74L92 74Q97 74 97 79L97 87Q97 92 92 92L8 92Q3 92 3 87L3 79Q3 74 8 74Z",
        },
        {
            name: "cloth",
            kind: "body",
            fill: "paper",
            path: "M10 69L46 69Q48 69 48 71L48 76Q48 78 46 78L10 78Q8 78 8 76L8 71Q8 69 10 69Z",
        },
    ],
    gesture: [
        { parts: ["needle"], shift: { x: 0, y: 5 } },
        { parts: ["cloth"], shift: { x: -6, y: 0 } },
    ],
};
