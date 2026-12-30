import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `vote`. */
export const voteEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.5, y: 49.1 },
    parts: [
        {
            name: "ballot",
            kind: "body",
            fill: "paper",
            path: "M28.7 3.7L64.3 -1.3Q67.3 -1.7 67.7 1.3L73.9 44.9Q74.3 47.8 71.3 48.3L35.7 53.3Q32.7 53.7 32.3 50.7L26.1 7.1Q25.7 4.2 28.7 3.7Z",
        },
        { name: "ballot", kind: "line", path: "M39 21L47 29L60 11", width: 7.6 },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M12 53H88V88Q88 94 82 94H18Q12 94 12 88Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "lid",
            kind: "body",
            fill: "hue",
            path: "M11 40L89 40Q94 40 94 45L94 52Q94 57 89 57L11 57Q6 57 6 52L6 45Q6 40 11 40Z",
        },
        {
            name: "slot",
            kind: "mark",
            path: "M27 45L73 45Q76 45 76 48L76 48.4Q76 51.4 73 51.4L27 51.4Q24 51.4 24 48.4L24 48Q24 45 27 45Z",
        },
        {
            name: "star",
            kind: "body",
            fill: "hue",
            path: "M50 62L53.7 70L62.4 71L55.9 76.9L57.6 85.5L50 81.2L42.4 85.5L44.1 76.9L37.6 71L46.3 70Z",
            isFlat: true,
        },
    ],
    gesture: [{ parts: ["ballot"], shift: { x: 0, y: 13 } }],
};
