import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `diary`. */
export const diaryEmblem: EmblemDrawing = {
    turn: 7,
    center: { x: 50.2, y: 50.7 },
    parts: [
        {
            name: "pages",
            kind: "body",
            fill: "paper",
            path: "M30 14L80 14Q85 14 85 19L85 89Q85 94 80 94L30 94Q25 94 25 89L25 19Q25 14 30 14Z",
        },
        {
            name: "cover",
            kind: "body",
            fill: "hue",
            path: "M23 8L73 8Q80 8 80 15L80 81Q80 88 73 88L23 88Q16 88 16 81L16 15Q16 8 23 8Z",
            light: { x: 14, y: 0 },
        },
        { name: "spine", kind: "mark", path: "M28 8H34V88H28Z" },
        {
            name: "strap",
            kind: "body",
            fill: "paper",
            path: "M51 40L82 40Q85 40 85 43L85 52Q85 55 82 55L51 55Q48 55 48 52L48 43Q48 40 51 40Z",
            isFlat: true,
        },
        {
            name: "lock",
            kind: "body",
            fill: "paper",
            path: "M59 71C46 61 39 54 39 44.600C39 33 54 30 59 41C64 30 79 33 79 44.600C79 54 72 61 59 71Z",
        },
        {
            name: "lock",
            kind: "mark",
            path: "M59 44.600A4.600 4.600 0 0 1 61.800 52.800L63 60H55L56.200 52.800A4.600 4.600 0 0 1 59 44.600Z",
        },
    ],
    gesture: [{ parts: ["lock"], turn: 20, pivot: { x: 59, y: 40 } }],
};
