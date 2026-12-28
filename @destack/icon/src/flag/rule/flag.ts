import { IconDrawing } from "../../icon/icon.ts";
import { CANTONS } from "./canton.ts";
import { CROSSES } from "./cross.ts";
import { EMBLEMS } from "./emblem.ts";
import type { Sketch } from "./sketch.ts";
import { STARS } from "./star.ts";
import { STRIPES } from "./stripe.ts";
import { TERRITORIES } from "./territory.ts";
import { TRIANGLES } from "./triangle.ts";
import { WRITINGS } from "./writing.ts";

/** The outlines a flag has: the common one, a square, or Nepal's two pennants. */
export const FLAG_FRAMES = {
    common: '<rect x="1.5" y="4.5" width="21" height="15" rx="2"',
    square: '<rect x="4.5" y="4.5" width="15" height="15" rx="2"',
    pennants: '<path d="M4.6 4.5L17.6 12.2H10.4L17.6 19.5H4.6Z"',
} as const;

/** The outline of a flag. */
export type FlagFrame = keyof typeof FLAG_FRAMES;

/** The flags with another outline than the common one. */
const FRAMED: Readonly<Record<string, FlagFrame>> = {
    ch: "square",
    va: "square",
    np: "pennants",
};

/** A flag: a sketch in its frame. */
export class Flag {
    /** The frame. */
    readonly frame: FlagFrame;
    /** The sketch the frame cuts. */
    readonly sketch: Sketch;

    /** Create a flag from its frame and its sketch. */
    constructor(frame: FlagFrame, sketch: Sketch) {
        this.frame = frame;
        this.sketch = sketch;
    }

    /** Draw the flag as an icon. */
    draw(): IconDrawing {
        return IconDrawing.flag(FLAG_FRAMES[this.frame], this.sketch.toString());
    }
}

/** The drawn flags by code, in code order. */
export const FLAGS: ReadonlyMap<string, Flag> = new Map(
    [STRIPES, CROSSES, CANTONS, TRIANGLES, STARS, EMBLEMS, TERRITORIES, WRITINGS]
        .flatMap((sketches) => Object.entries(sketches))
        .toSorted(([one], [other]) => (one < other ? -1 : 1))
        .map(([code, sketch]) => [code, new Flag(FRAMED[code] ?? "common", sketch)] as const),
);
