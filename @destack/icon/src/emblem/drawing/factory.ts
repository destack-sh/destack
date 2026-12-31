import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `factory`. */
export const factoryEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.6, y: 55.5 },
    parts: [
        { name: "chimney", kind: "body", fill: "hue", path: "M66 90L70 7H88L92 90Z" },
        {
            name: "hall",
            kind: "body",
            fill: "paper",
            path: "M5 90V46L31 28V46L57 28V46L80 30V90Z",
            light: { x: 16, y: 0 },
        },
        {
            name: "windows",
            kind: "body",
            fill: "hue",
            path: "M17 60L28 60Q29 60 29 61L29 72Q29 73 28 73L17 73Q16 73 16 72L16 61Q16 60 17 60Z",
            isFlat: true,
        },
        {
            name: "windows",
            kind: "body",
            fill: "hue",
            path: "M39 60L50 60Q51 60 51 61L51 72Q51 73 50 73L39 73Q38 73 38 72L38 61Q38 60 39 60Z",
            isFlat: true,
        },
        {
            name: "base",
            kind: "body",
            fill: "hue",
            path: "M4 82L96 82Q99 82 99 85L99 92Q99 95 96 95L4 95Q1 95 1 92L1 85Q1 82 4 82Z",
        },
    ],
    gesture: [{ parts: ["chimney"], shift: { x: 0, y: -6 } }],
};
