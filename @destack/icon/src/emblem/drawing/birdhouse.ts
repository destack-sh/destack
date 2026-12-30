import type { EmblemDrawing } from "../emblem.ts";

/** The emblem of `birdhouse`. */
export const birdhouseEmblem: EmblemDrawing = {
    turn: 0,
    center: { x: 49.4, y: 51.2 },
    parts: [
        {
            name: "pole",
            kind: "body",
            fill: "hue",
            path: "M45 80L55 80Q57 80 57 82L57 98Q57 100 55 100L45 100Q43 100 43 98L43 82Q43 80 45 80Z",
        },
        {
            name: "house",
            kind: "body",
            fill: "paper",
            path: "M19 40L50 14L81 40V84H19Z",
            light: { x: 11, y: 0 },
        },
        { name: "hole", kind: "mark", path: "M39 51a11 11 0 1 1 22 0a11 11 0 1 1 -22 0Z" },
        { name: "perch", kind: "rod", path: "M50 71V72", width: 11 },
        {
            name: "roof",
            kind: "body",
            fill: "hue",
            path: "M46 5Q50 2 54 5L95 39L87 50L50 20L13 50L5 39Z",
        },
    ],
    gesture: [{ parts: ["roof"], shift: { x: 0, y: -7 } }],
};
