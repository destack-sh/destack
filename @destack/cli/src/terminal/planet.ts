import { nth } from "@destack/schema";
import type { Terminal } from "./terminal.ts";

/** What a dot of the planet shows: the ring in the terminal's own colour, the globe, or nothing. */
type Ink = "ring" | "signal" | "shadow" | "none";

/** The characters of the four dots in a cell, by the dots set: 1, 2, 4 and 8 in reading order. */
const DOTS = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█";

/** Where the samples of a dot lie along each side, as shares of it. */
const SAMPLES = [1 / 6, 1 / 2, 5 / 6];

/** The colours of the globe's lit and dark side, which stay orange among 256 colours. */
const INKS = { signal: "#ff792e", shadow: "#c9502a" } as const;

/** The globe's centre and radius, in the units of the brand's mark. */
const GLOBE = { x: 16, y: 16, radius: 10.6 };

/** The circle whose overlap with the globe is its dark side. */
const SHADOW = { x: 20.8, y: 20.2, radius: 11 };

/** The ring's extent across and down from the centre. */
const RING = { across: 15.4, down: 4.6 };

/** The width of the drawing in the mark's units, the ring with its band. */
const EXTENT = 34;

/** Half the width of the ring's band, a dot at this size. */
const BAND = 0.95;

/** The radius of the moon, wider than the ring. */
const MOON = 2.5;

/** The room around the moon, which sets it apart from the ring. */
const ROOM = 1.3;

/** The ring's inclination, in radians. */
const TILT = (-22 * Math.PI) / 180;

/** The mark's planet as a terminal draws it, four dots to a character. */
export class Planet {
    /** The width in characters. */
    static readonly columns = 22;
    /** The height in lines. */
    static readonly rows = 9;

    /** The terminal whose colours it takes. */
    readonly #terminal: Pick<Terminal, "paint">;

    /** Draw on a terminal. */
    constructor(terminal: Pick<Terminal, "paint">) {
        this.#terminal = terminal;
    }

    /** Draw its lines, with a moon at an angle of the ring. */
    draw(moon?: number): string[] {
        return Array.from({ length: Planet.rows }, (_, row) =>
            Array.from({ length: Planet.columns }, (__, column) =>
                this.#cell(column, row, moon),
            ).join(""),
        );
    }

    /** Draw one character from its four dots, in the two inks that a cell can show. */
    #cell(column: number, row: number, moon: number | undefined): string {
        // read the dots, and keep the two inks that most of them have
        const dots = [0, 1, 2, 3].map((dot) =>
            inkOf(column * 2 + (dot % 2), row * 2 + Math.floor(dot / 2), moon),
        );
        const inks = commonest(dots).slice(0, 2);
        const kept = dots.map((dot) => (inks.includes(dot) ? dot : nearest(dot, inks)));

        // paint the ring in front
        const front = kept.includes("ring") ? "ring" : kept.find((dot) => dot !== "none");
        if (front === undefined) {
            return " ";
        }
        const back = kept.find((dot) => dot !== front) ?? "none";
        const shape = kept.reduce((sum, dot, index) => sum + (dot === front ? 2 ** index : 0), 0);

        return this.#terminal.paint(DOTS.charAt(shape), hexOf(front), hexOf(back));
    }
}

/** Read what most samples of a dot show. */
function inkOf(column: number, row: number, moon: number | undefined): Ink {
    // measure a dot, which is twice as high as wide
    const width = EXTENT / (Planet.columns * 2);
    const left = GLOBE.x - EXTENT / 2;
    const top = GLOBE.y - Planet.rows * width * 2;
    const inks = SAMPLES.flatMap((down) =>
        SAMPLES.map((across) =>
            inkAt(left + (column + across) * width, top + (row + down) * width * 2, moon),
        ),
    );

    return nth(commonest(inks), 0);
}

/** Read what a point of the mark shows. */
function inkAt(x: number, y: number, moon: number | undefined): Ink {
    // turn the point into the ring's own directions
    const [right, below] = [x - GLOBE.x, y - GLOBE.y];
    const along = right * Math.cos(TILT) + below * Math.sin(TILT);
    const down = below * Math.cos(TILT) - right * Math.sin(TILT);
    const isWithin = (band: number) =>
        (along / (RING.across + band)) ** 2 + (down / (RING.down + band)) ** 2 <= 1;
    const isGlobe = Math.hypot(right, below) <= GLOBE.radius;

    // measure how far the moon is, which the globe covers when behind it
    const distance =
        moon === undefined || (Math.sin(moon) <= 0 && isGlobe)
            ? Number.POSITIVE_INFINITY
            : Math.hypot(along - RING.across * Math.cos(moon), down - RING.down * Math.sin(moon));

    // draw the moon with room around it
    const isRing = isWithin(BAND) && !isWithin(-BAND) && (down > 0 || !isGlobe);
    if (distance <= MOON) {
        return "ring";
    } else if (distance <= MOON + ROOM) {
        return "none";
    }
    // draw the ring over the globe in front, and behind it otherwise
    else if (isRing) {
        return "ring";
    }
    // draw the globe with its shadow side
    else if (isGlobe) {
        return Math.hypot(x - SHADOW.x, y - SHADOW.y) <= SHADOW.radius ? "shadow" : "signal";
    } else {
        return "none";
    }
}

/** List inks by how often they occur, the most frequent first. */
function commonest(inks: readonly Ink[]): Ink[] {
    const count = (ink: Ink) => inks.filter((each) => each === ink).length;

    return [...new Set(inks)].toSorted((left, right) => count(right) - count(left));
}

/** Read the ink that stands in for one a cell has no room for. */
function nearest(ink: Ink, inks: readonly Ink[]): Ink {
    const globe = inks.find((each) => each === "signal" || each === "shadow");
    const isGlobe = ink === "signal" || ink === "shadow";

    return (isGlobe ? globe : inks.find((each) => each === "none")) ?? nth(inks, 0);
}

/** Read an ink's colour, the terminal's own for the ring and the ground. */
function hexOf(ink: Ink): string | undefined {
    return ink === "signal" || ink === "shadow" ? INKS[ink] : undefined;
}
