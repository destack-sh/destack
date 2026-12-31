import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `piggy-bank`. */
export const piggyBankEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 51, y: 54.8 },
    parts: [
        {
            name: "coin",
            kind: "body",
            fill: "hue",
            path: "M35.2 27a13.4 13.4 0 1 1 26.8 0a13.4 13.4 0 1 1 -26.8 0Z",
        },
        { name: "coin", kind: "line", path: "M48.6 19.4V26", width: 5 },
        {
            name: "tail",
            kind: "line",
            path: "M17 58.6C9.4 60.4 6.6 52 12.4 49.4",
            width: 5.6,
            isLoose: true,
        },
        {
            name: "pig",
            kind: "body",
            fill: "paper",
            path: "M15.4 60C15.4 43.4 30 35 48 35C55.6 35 62 36.4 67.6 39.2L77.6 31.6Q81 29.6 81 33.6L80.4 46.8C82.6 49.4 84.2 52 85.2 54.8L89.6 55.4Q93 56 93 59.2V67.4Q93 70.4 90 71L84.4 72.2C82.2 76.2 79.2 79.4 75.6 81.8V89.4Q75.6 92.4 72.6 92.4H64.6Q61.8 92.4 61.6 89.6L61.2 87C54 88.2 46 88.2 39.4 87L39 89.6Q38.8 92.4 36 92.4H28Q25 92.4 25 89.4V81.4C19 76 15.4 69 15.4 60Z",
            light: { x: 2, y: 13 },
        },
        { name: "slot", kind: "line", path: "M39.6 46.4H57.6", width: 5.4 },
        { name: "eye", kind: "mark", path: "M67.4 54.6a4 4 0 1 1 8 0a4 4 0 1 1 -8 0Z" },
    ],
    gesture: [{ parts: ["coin"], shift: { x: 0, y: 12 } }],
};
