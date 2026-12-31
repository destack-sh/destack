import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `anvil`. */
export const anvilEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51.1, y: 50.5 },
    parts: [
        {
            name: "anvil",
            kind: "body",
            fill: "paper",
            path: "M9 53H67Q82 53 91 45.6V58Q83 71 65 72Q62 78 67 82.6H78V92H23V82.6H34Q39 78 36 72Q17 69 9 53Z",
            light: { x: 0, y: 11 },
        },
        { name: "hammer", kind: "rod", path: "M50 28L86 9", width: 8 },
        {
            name: "hammer",
            kind: "body",
            fill: "hue",
            path: "M30.4 19.6L41 14Q44.6 12.1 46.4 15.7L57.2 36Q59.1 39.5 55.6 41.4L45 47Q41.4 48.9 39.6 45.3L28.8 25Q26.9 21.5 30.4 19.6Z",
        },
        {
            name: "spark",
            kind: "line",
            path: "M22 42L14 35M20 28L11 25.6",
            width: 4.8,
            isLoose: true,
            isDetail: true,
        },
    ],
    gesture: [{ parts: ["hammer"], turn: 14, pivot: { x: 88, y: 16 } }],
};
