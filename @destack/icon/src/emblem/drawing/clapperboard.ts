import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `clapperboard`. */
export const clapperboardEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 50.1, y: 51.1 },
    parts: [
        {
            name: "board",
            kind: "body",
            fill: "paper",
            path: "M13 40L87 40Q92 40 92 45L92 87Q92 92 87 92L13 92Q8 92 8 87L8 45Q8 40 13 40Z",
            light: { x: 18, y: 0 },
        },
        {
            name: "band",
            kind: "body",
            fill: "hue",
            path: "M13 40H87Q92 40 92 45V56H8V45Q8 40 13 40Z",
            isFlat: true,
        },
        {
            name: "band",
            kind: "mark",
            path: "M22 40H36L30 56H16ZM48 40H62L56 56H42ZM74 40H88L82 56H68Z",
        },
        { name: "text", kind: "line", path: "M22 69H58M22 80H44", width: 5.4 },
        {
            name: "stick",
            kind: "body",
            fill: "paper",
            path: "M7.3 26.4L88.8 6.1L92.7 21.6L11.2 41.9Z",
        },
        {
            name: "stick",
            kind: "mark",
            path: "M12.2 25.2L25.7 21.8L35.4 35.9L21.9 39.3ZM37.4 18.9L51 15.5L60.7 29.6L47.1 33ZM62.6 12.6L76.2 9.2L85.9 23.3L72.3 26.7Z",
        },
    ],
    gesture: [{ parts: ["stick"], turn: -9, pivot: { x: 10, y: 38 } }],
};
