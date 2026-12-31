import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `credit-card`. */
export const creditCardEmblem: EmblemDrawing = {
    turn: -8,
    center: { x: 50, y: 50 },
    parts: [
        {
            name: "card",
            kind: "body",
            fill: "paper",
            path: "M12 19H88Q97 19 97 28V72Q97 81 88 81H12Q3 81 3 72V28Q3 19 12 19Z",
            light: { x: 19, y: 0 },
        },
        { name: "stripe", kind: "body", fill: "hue", path: "M3 33H97V48H3Z", isFlat: true },
        {
            name: "chip",
            kind: "body",
            fill: "hue",
            path: "M17 58H29Q32 58 32 61V68Q32 71 29 71H17Q14 71 14 68V61Q14 58 17 58Z",
            isFlat: true,
        },
        { name: "text", kind: "line", path: "M62 65H84", width: 4.6 },
    ],
    gesture: [{ turn: 11, pivot: { x: 50, y: 88 } }],
};
