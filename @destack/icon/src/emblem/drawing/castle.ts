import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `castle`. */
export const castleEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.6, y: 49.8 },
    parts: [
        { name: "pole", kind: "rod", path: "M50 56V2", width: 8 },
        { name: "flag", kind: "body", fill: "hue", path: "M51 0H86L78 11L86 22H51Z" },
        {
            name: "walls",
            kind: "body",
            fill: "paper",
            path: "M4 94V28H12V37H20V28H30V60H41V52H46V60H54V52H59V60H70V28H80V37H88V28H96V94Z",
            light: { x: 19, y: 0 },
        },
        {
            name: "gate",
            kind: "body",
            fill: "hue",
            path: "M37 94V84A13 13 0 0 1 63 84V94Z",
            isFlat: true,
        },
        {
            name: "windows",
            kind: "mark",
            path: "M17 48L18 48Q21 48 21 51L21 59Q21 62 18 62L17 62Q14 62 14 59L14 51Q14 48 17 48ZM80 48L81 48Q84 48 84 51L84 59Q84 62 81 62L80 62Q77 62 77 59L77 51Q77 48 80 48Z",
        },
    ],
    gesture: [{ parts: ["flag"], turn: -10, pivot: { x: 50, y: 11 } }],
};
