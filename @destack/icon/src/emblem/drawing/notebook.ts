import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `notebook`. */
export const notebookEmblem: EmblemDrawing = {
    turn: -7,
    center: { x: 52.2, y: 50 },
    parts: [
        {
            name: "pages",
            kind: "body",
            fill: "paper",
            path: "M30 12L82 12Q87 12 87 17L87 89Q87 94 82 94L30 94Q25 94 25 89L25 17Q25 12 30 12Z",
        },
        {
            name: "cover",
            kind: "body",
            fill: "paper",
            path: "M24 7L76 7Q82 7 82 13L82 83Q82 89 76 89L24 89Q18 89 18 83L18 13Q18 7 24 7Z",
            light: { x: 10, y: 0 },
        },
        {
            name: "marble",
            kind: "mark",
            path: "M43 14Q50 10 53 17Q60 13 59 21Q52 26 48 21Q41 22 43 14ZM67 13Q76 11 75 20Q70 25 66 20ZM41 66Q48 62 52 68Q50 77 43 76Q38 71 41 66ZM60 67Q67 64 74 69Q75 79 68 79Q63 78 62 74Q57 72 60 67ZM52 80Q58 78 58 84H50Z",
        },
        {
            name: "spine",
            kind: "body",
            fill: "hue",
            path: "M24 7H35V89H24Q18 89 18 83V13Q18 7 24 7Z",
            isFlat: true,
        },
        {
            name: "label",
            kind: "body",
            fill: "paper",
            path: "M45 31L72 31Q75 31 75 34L75 54Q75 57 72 57L45 57Q42 57 42 54L42 34Q42 31 45 31Z",
            isFlat: true,
        },
        { name: "label", kind: "line", path: "M49 40H68M49 48H60", width: 4.8 },
    ],
    gesture: [{ parts: ["cover", "marble", "spine", "label"], turn: -8, pivot: { x: 18, y: 89 } }],
};
