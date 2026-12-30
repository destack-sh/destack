import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `shopping-basket`. */
export const shoppingBasketEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.6, y: 49.3 },
    parts: [
        { name: "handle", kind: "rod", path: "M22 38Q26 7 50 7T78 38", width: 9 },
        {
            name: "basket",
            kind: "body",
            fill: "paper",
            path: "M9 42H91L82 86Q81 93 74 93H26Q19 93 18 86Z",
            light: { x: 10, y: 0 },
        },
        { name: "weave", kind: "line", path: "M34 58L37 80M50 58V80M66 58L63 80", width: 5.4 },
        {
            name: "rim",
            kind: "body",
            fill: "hue",
            path: "M9 33L91 33Q97 33 97 39L97 42Q97 48 91 48L9 48Q3 48 3 42L3 39Q3 33 9 33Z",
        },
    ],
    gesture: [{ feel: "swing", turn: 9, pivot: { x: 50, y: 8 } }],
};
