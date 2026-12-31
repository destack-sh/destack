import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `mail`. */
export const mailEmblem: EmblemDrawing = {
    turn: -7,
    center: { x: 49.7, y: 53.9 },
    parts: [
        {
            name: "env",
            kind: "body",
            fill: "paper",
            path: "M15.4 27L83 25.6Q89.4 25.6 89.6 32L90.6 75Q90.6 81.4 84.2 81.6L17 83Q10.6 83 10.4 76.6L9.4 33.4Q9.2 27.2 15.4 27Z",
            light: { x: 17, y: 0 },
        },
        {
            name: "flap",
            kind: "line",
            path: "M12.8 32Q29 48.6 45.4 59.6Q50.4 62.6 55.2 59.2Q71.6 47.8 86.8 30.4",
            width: 5,
        },
        {
            name: "seal",
            kind: "body",
            fill: "hue",
            path: "M36.4 58.6a14 14 0 1 1 28 0a14 14 0 1 1 -28 0Z",
        },
        {
            name: "seal",
            kind: "mark",
            path: "M50.400 67C43 61.500 41.500 58.500 41.500 55.500C41.500 50.500 48 49.500 50.400 54C52.800 49.500 59.300 50.500 59.300 55.500C59.300 58.500 57.800 61.500 50.400 67Z",
        },
    ],
    gesture: [{ turn: 11, pivot: { x: 50, y: 80 }, shift: { x: 0, y: -4 } }],
};
