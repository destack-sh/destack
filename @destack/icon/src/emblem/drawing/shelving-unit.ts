import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `shelving-unit`. */
export const shelvingUnitEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 52 },
    parts: [
        {
            name: "crate",
            kind: "body",
            fill: "paper",
            path: "M20 15L44 15Q46 15 46 17L46 40Q46 42 44 42L20 42Q18 42 18 40L18 17Q18 15 20 15Z",
            light: { x: 8, y: 0 },
        },
        {
            name: "crate",
            kind: "body",
            fill: "hue",
            path: "M56 23L77 23Q79 23 79 25L79 40Q79 42 77 42L56 42Q54 42 54 40L54 25Q54 23 56 23Z",
        },
        {
            name: "crate",
            kind: "body",
            fill: "hue",
            path: "M21 58L40 58Q42 58 42 60L42 78Q42 80 40 80L21 80Q19 80 19 78L19 60Q19 58 21 58Z",
        },
        {
            name: "crate",
            kind: "body",
            fill: "paper",
            path: "M50 53L78 53Q80 53 80 55L80 78Q80 80 78 80L50 80Q48 80 48 78L48 55Q48 53 50 53Z",
            light: { x: 8, y: 0 },
        },
        { name: "shelf", kind: "rod", path: "M12 45H88M12 83H88", width: 9 },
        { name: "post", kind: "rod", path: "M11 9V95M89 9V95", width: 9 },
    ],
    gesture: [{ parts: ["crate"], shift: { x: 0, y: -6 } }],
};
