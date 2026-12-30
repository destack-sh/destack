import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `layers`. */
export const layersEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.6 },
    parts: [
        { name: "slab47", kind: "body", fill: "paper", path: "M12 63L50 79V93L12 77Z" },
        { name: "slab47", kind: "body", fill: "hue", path: "M50 79L88 63V77L50 93Z" },
        { name: "slab47", kind: "body", fill: "paper", path: "M50 47L88 63L50 79L12 63Z" },
        { name: "slab27", kind: "body", fill: "paper", path: "M12 43L50 59V73L12 57Z" },
        { name: "slab27", kind: "body", fill: "hue", path: "M50 59L88 43V57L50 73Z" },
        { name: "slab27", kind: "body", fill: "paper", path: "M50 27L88 43L50 59L12 43Z" },
        { name: "slab7", kind: "body", fill: "paper", path: "M12 23L50 39V53L12 37Z" },
        { name: "slab7", kind: "body", fill: "hue", path: "M50 39L88 23V37L50 53Z" },
        { name: "slab7", kind: "body", fill: "shade", path: "M50 7L88 23L50 39L12 23Z" },
    ],
    gesture: [
        { parts: ["slab7"], shift: { x: 0, y: -8 } },
        { parts: ["slab47"], shift: { x: 0, y: 6 } },
    ],
};
