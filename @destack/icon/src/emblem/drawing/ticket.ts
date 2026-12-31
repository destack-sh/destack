import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `ticket`. */
export const ticketEmblem: EmblemDrawing = {
    turn: -14,
    center: { x: 50.7, y: 48.7 },
    parts: [
        {
            name: "back",
            kind: "body",
            fill: "hue",
            path: "M26.5 7.9L95.7 27.8Q100.5 29.2 99.1 34L89.7 66.6Q88.3 71.4 83.5 70.1L14.3 50.2Q9.5 48.8 10.9 44L20.3 11.4Q21.7 6.6 26.5 7.9Z",
        },
        {
            name: "ticket",
            kind: "body",
            fill: "paper",
            path: "M8 33H92V46A9 9 0 0 0 92 64V77H8V64A9 9 0 0 0 8 46Z",
            light: { x: 18, y: 0 },
        },
        { name: "tear", kind: "line", path: "M68 41V45M68 53V57M68 65V69", width: 5 },
        {
            name: "star",
            kind: "body",
            fill: "hue",
            path: "M39 40L43.2 49.2L53.3 50.4L45.8 57.2L47.8 67.1L39 62.2L30.2 67.1L32.2 57.2L24.7 50.4L34.8 49.2Z",
            isFlat: true,
        },
    ],
    gesture: [
        {
            parts: ["ticket", "tear", "star"],
            turn: -7,
            pivot: { x: 50, y: 90 },
            shift: { x: -5, y: 0 },
        },
    ],
};
