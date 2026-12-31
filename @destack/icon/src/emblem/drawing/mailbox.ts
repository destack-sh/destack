import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `mailbox`. */
export const mailboxEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 48.2, y: 51.8 },
    parts: [
        {
            name: "post",
            kind: "body",
            fill: "hue",
            path: "M44 66L56 66Q58 66 58 68L58 96Q58 98 56 98L44 98Q42 98 42 96L42 68Q42 66 44 66Z",
        },
        { name: "flag", kind: "rod", path: "M72 45V13", width: 8 },
        {
            name: "flag",
            kind: "body",
            fill: "hue",
            path: "M70 9L87 9Q89 9 89 11L89 23Q89 25 87 25L70 25Q68 25 68 23L68 11Q68 9 70 9Z",
        },
        {
            name: "box",
            kind: "body",
            fill: "paper",
            path: "M31 24H71Q93 24 93 46V73H31Z",
            light: { x: 14, y: 0 },
        },
        { name: "door", kind: "body", fill: "hue", path: "M7 48Q7 24 30 24T53 48V73H7Z" },
        { name: "letter", kind: "body", fill: "paper", path: "M-1 45L36 40L39 61L2 66Z" },
        { name: "letter", kind: "line", path: "M4 47L20 55L33 43", width: 4.4 },
    ],
    gesture: [
        { parts: ["flag"], turn: 32, pivot: { x: 72, y: 45 } },
        { parts: ["letter"], shift: { x: -7, y: 1 } },
    ],
};
