/** The pixels a marker's strokes may run past the element on each side. */
export const BLEED = 14;

/** The attribute of a highlighted element, which the site's stylesheet draws. */
const HIGHLIGHT = "data-highlight";

/** The attribute on the element whose note is selected. */
const SELECTED = "data-selected";

/** The height one swipe covers, about a line of text. */
const LINE_HEIGHT = 24;

/** The pixels a swipe runs over a line above and below. */
const LAP = { least: 4, most: 8 } as const;

/** The pixels the chisel tip leans, which slants both ends of a swipe. */
const SLANT = { least: 2, most: 9 } as const;

/** The pixels between the points an edge wavers at, about a wrist's movement. */
const STEP = 46;

/** The ink of a swipe, and of the stretch gone over again, as shares. */
const INK = { least: 0.62, most: 0.82, again: 0.45, end: 0.3 } as const;

/** How round a ring's corners are, from 0 for a box to 1 for an ellipse. */
const ROUNDING = { least: 0.2, most: 0.42 } as const;

/** How round a ring around a large area is, whose corners would cut its text. */
const AREA_ROUNDING = { least: 0.12, most: 0.2 } as const;

/** How many times as high as wide a column is, which has a fill of its own. */
const COLUMN = 3;

/** How round a ring around a single line of text is. */
const LINE_ROUNDING = { least: 0.45, most: 0.75 } as const;

/** The ways the hand draws a ring, each beside another kind. */
const RINGS = ["loop", "twice", "box", "open"] as const;

/** The ways the hand fills words, each beside another kind. */
const FILLS = ["underlined", "scribble", "swipe"] as const;

/** The area in square pixels up to which a ring also has a fill behind. */
const WASH = 40_000;

/** The width of the tip that scribbles over an area. */
const TIP = { least: 17, most: 27 } as const;

/** The way down with each turn of a scribble, as a share of the tip: half of it leaves no gap. */
const TURN = { least: 0.44, most: 0.6 } as const;

/** How often each line is drawn: once for rest, then the ones it boils between while selected. */
export const DRAWINGS = 7;

/** The drawings of a fill, from none of it to all: 30 a second for half a second. */
const COATS = 16;

/** The pixels a line drawn again is off at most in each of two waves, on its long stretches. */
const DRIFTS = [0.94, 0.56] as const;

/** How fast a line drawn again drifts from one of its points to the next, in radians. */
const DRIFT_TURN = { least: 0.25, most: 0.7 } as const;

/** The pixels a line drawn again starts and ends early or late. */
const OVERRUN = 3;

/** The turn at a point from which it is a corner, which the hand meets each time, in radians. */
const CORNER = 0.6;

/** The share of the drift a corner leaves out. */
const CORNER_CALM = 0.75;

/** The height up to which an element is a single line of text. */
const LINE = 36;

/** The computed color of an element without a fill. */
const TRANSPARENT = "rgba(0, 0, 0, 0)";

/** The width up to which an element is a few words. */
const PHRASE = 240;

/** A box in pixels. */
type Box = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};

/** A point of a stroke. */
type Point = { readonly x: number; readonly y: number };

/** A fill of the marker: its shape, and the ways the tip went over it. */
type Fill = {
    /** The shape. */
    readonly shape: string;
    /** The ways, one after another. */
    readonly ways: readonly Stroke[];
};

/** A stroke of the pen or the marker. */
export type Stroke = {
    /** The path of its middle. */
    readonly path: string;
    /** The width in pixels. */
    readonly width: number;
};

/** The line on an element, drawn several times by the same hand. */
export type Ink = {
    /** The width of the drawings, the element's with the bleed. */
    readonly width: number;
    /** The height of the drawings. */
    readonly height: number;
    /** The strokes of each drawing, the one at rest first. */
    readonly drawings: readonly (readonly Stroke[])[];
};

/** What to draw on an element, the same for the same place and turn. */
type Drawing = {
    /** What the hand's motion comes from. */
    readonly seed: string;
    /** Which of the ways to draw is next. */
    readonly turn: number;
};

/** The strokes on an element: what they were drawn for, and the line over it. */
type Strokes = {
    /** What the hand's motion comes from. */
    readonly seed: string;
    /** The seed, with the size drawn for. */
    readonly key: string;
    /** The line around or below, undefined for none. */
    readonly ink: Ink | undefined;
};

/** The strokes drawn on each element. */
const DRAWN = new WeakMap<Element, Strokes>();

/** Whether each element has a fill of its own, as read while no pointer was on it. */
const FILLED = new WeakMap<Element, boolean>();

/** A marker in one hand's motion: the same seed draws the same strokes. */
export class Marker {
    /** The state of the hand's random motion. */
    #state: number;

    /** What shakes the hand, undefined in the drawing at rest. */
    readonly #tremor: Marker | undefined;

    /** Take up a marker for a drawing, its motion hashed from a seed. */
    constructor(seed: string, drawing = 0) {
        this.#tremor = drawing === 0 ? undefined : new Marker(`${seed} ${String(drawing)}`);
        this.#state = new TextEncoder()
            .encode(seed)
            .reduce((state, byte) => Math.imul(state ^ byte, 0x01000193) >>> 0, 0x811c9dc5);
    }

    /**
     * Highlight an element: a few bare words with a fill behind, the rest with a ring around.
     *
     * A small ring has a fill behind too, and some words a line below.
     * The strokes on an element stretch with it while it resizes.
     * The fill shows on the element, and the line is returned to lie over the app and its frame.
     */
    static draw(element: Element, { seed, turn }: Drawing, isResizing: boolean): Ink | undefined {
        // measure the element before any zoom around, which scales the strokes with it
        const outer = element.getBoundingClientRect();
        const width = element instanceof HTMLElement ? element.offsetWidth : outer.width;
        const height = element instanceof HTMLElement ? element.offsetHeight : outer.height;
        const zoom = outer.width / Math.max(1, width);
        const inner = Marker.boxOf(element);
        const words = {
            x: (inner.x - outer.x) / zoom,
            y: (inner.y - outer.y) / zoom,
            width: inner.width / zoom,
            height: inner.height / zoom,
        };

        // keep the strokes drawn at this size, unless the element's own style replaced them
        const key = [seed, turn, width, height, words.x, words.width].map(String).join(" ");
        const isKept =
            !(element instanceof HTMLElement) ||
            element.style.getPropertyValue("--marker-fill") !== "";
        const drawn = DRAWN.get(element);
        const isAlike = isResizing ? drawn?.seed === seed : drawn?.key === key;
        if (isKept && element.hasAttribute(HIGHLIGHT) && isAlike) {
            return drawn?.ink;
        }

        // pick the way whose turn it is
        const isRinged = Marker.#isRinged(element);
        const ring = RINGS[turn % RINGS.length] ?? "loop";
        const fill = FILLS[turn % FILLS.length] ?? "underlined";
        const isBare = isRinged && (width * height >= WASH || height > width * COLUMN);
        const area = isRinged ? { x: 0, y: 0, width, height } : words;
        const isScribbled = isRinged || fill === "scribble";

        // draw the fill behind once
        const pen = new Marker(seed);
        const behind = isBare ? undefined : isScribbled ? pen.scribble(area) : pen.cover(words);
        const image = behind && Marker.#image(width, height, behind);

        // draw the line several times
        const isLined = isRinged || fill === "underlined";
        const drawings = Array.from({ length: DRAWINGS }, (_, index) => {
            const hand = new Marker(seed, index);

            return isRinged ? hand.ring(width, height, ring) : [hand.underline(words)];
        });
        const ink = isLined
            ? { width: width + 2 * BLEED, height: height + 2 * BLEED, drawings }
            : undefined;

        // show the fill, and keep the line
        if (element instanceof HTMLElement) {
            element.style.setProperty("--marker-fill", image ?? "none");
        }
        const strokes = [...(image === undefined ? [] : ["behind"]), ...(isRinged ? ["ring"] : [])];
        element.setAttribute(HIGHLIGHT, strokes.join(" "));
        DRAWN.set(element, { seed, key, ink });

        return ink;
    }

    /** Clear the highlight of an element. */
    static clear(element: Element): void {
        element.removeAttribute(HIGHLIGHT);
        element.removeAttribute(SELECTED);
    }

    /** Go over an element a second time while a pointer is on its note. */
    static select(element: Element, isSelected: boolean): void {
        element.toggleAttribute(SELECTED, isSelected);
    }

    /** Find the box on screen that a highlight covers: the words, or the element in a ring. */
    static boxOf(element: Element): Box {
        // take the whole element in a ring
        const outer = element.getBoundingClientRect();
        if (Marker.#isRinged(element)) {
            return outer;
        }

        // find the words and pictures in it
        const range = document.createRange();
        range.selectNodeContents(element);
        const pictures = [...element.querySelectorAll("svg, img")];
        const boxes = [
            ...range.getClientRects(),
            ...pictures.map((picture) => picture.getBoundingClientRect()),
        ].filter((box) => box.width > 0 && box.width < outer.width - 1);
        if (boxes.length === 0) {
            return outer;
        }

        // join them, within the element
        const left = Math.max(outer.left, Math.min(...boxes.map((box) => box.left)));
        const right = Math.min(outer.right, Math.max(...boxes.map((box) => box.right)));
        const top = Math.max(outer.top, Math.min(...boxes.map((box) => box.top)));
        const bottom = Math.min(outer.bottom, Math.max(...boxes.map((box) => box.bottom)));

        return { x: left, y: top, width: right - left, height: bottom - top };
    }

    /** Report whether an element takes a ring, as one with a fill or more than a few words does. */
    static #isRinged(element: Element): boolean {
        const { width, height } = element.getBoundingClientRect();

        return Marker.#isFilled(element) || height > LINE || width > PHRASE;
    }

    /** Report whether an element has a fill of its own, apart from the one a pointer gives it. */
    static #isFilled(element: Element): boolean {
        // read the fill once, at rest
        const isResting = !element.matches(":hover") && element.getAnimations().length === 0;
        if (!FILLED.has(element) && isResting) {
            FILLED.set(element, getComputedStyle(element).backgroundColor !== TRANSPARENT);
        }

        return FILLED.get(element) ?? false;
    }

    /** Swipe a chisel tip over the words of an element, once for each line. */
    cover(words: Box): Fill {
        // swipe over each line, the tip held in another way each time
        const count = Math.max(1, Math.round(words.height / LINE_HEIGHT));
        const line = words.height / count;
        const swipes = Array.from({ length: count }, (_, index) => {
            // cover the line, a little past the words
            const above = this.#between(LAP.least, LAP.most);
            const below = this.#between(LAP.least, LAP.most);
            const slant = this.#between(SLANT.least, SLANT.most) * this.#sign();
            const swipe = {
                x: BLEED + words.x + this.#between(-9, -4),
                y: BLEED + words.y + line * index - above,
                width: words.width + this.#between(9, 16),
                height: line + above + below,
            };

            // go over a stretch again, a little off, and rest at the end
            const share = this.#between(0.3, 0.75);
            const again = {
                x: swipe.x + swipe.width * this.#between(0.02, 1 - share),
                y: swipe.y + this.#between(-1, 5),
                width: swipe.width * share,
                height: swipe.height * this.#between(0.6, 0.95),
            };
            const rest = Math.abs(slant);
            const end = { ...swipe, x: swipe.x + swipe.width - rest, width: rest };

            // draw the swipe, the stretch and the end
            const shape = [
                this.#swipe(swipe, slant, this.#between(INK.least, INK.most)),
                this.#swipe(again, slant, INK.again),
                this.#swipe(end, slant, INK.end),
            ].join("");

            // go from end to end, past the slant and the bow of both
            const middle = (swipe.y + swipe.height / 2).toFixed(1);
            const from = (swipe.x - SLANT.most).toFixed(1);
            const to = (swipe.x + swipe.width + SLANT.most).toFixed(1);
            const way = {
                path: `M${from} ${middle}L${to} ${middle}`,
                width: swipe.height + 2 * LAP.most,
            };

            return { shape, way };
        });

        return {
            shape: swipes.map(({ shape }) => shape).join(""),
            ways: swipes.map(({ way }) => way),
        };
    }

    /** Scribble back and forth over a box in one line. */
    scribble(area: Box): Fill {
        // turn at each side, a little unevenly, on the way down
        const tip = Math.min(this.#between(TIP.least, TIP.most), area.height * 0.8);
        const top = BLEED + area.y + tip / 2 - this.#between(LAP.least, LAP.most);
        const bottom = BLEED + area.y + area.height - tip / 2 + this.#between(LAP.least, LAP.most);
        const step = tip * this.#between(TURN.least, TURN.most);
        const turns = Math.max(2, Math.round((bottom - top) / step));
        const isMirrored = this.#sign() < 0;
        const points = Array.from({ length: turns + 1 }, (_, index) => {
            const isLeft = (index % 2 === 0) !== isMirrored;
            const side = isLeft ? area.x : area.x + area.width;

            return {
                x: BLEED + side + (isLeft ? 1 : -1) * this.#between(-3, 9),
                y: top + ((bottom - top) * index) / turns + this.#between(-1.5, 1.5),
            };
        });
        const line = points.map(({ x, y }) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");

        // draw the line, whose way the tip goes again
        const shape = `<path fill="none" stroke="#000" stroke-width="${tip.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" opacity="${this.#between(INK.least, INK.most).toFixed(2)}" d="M${line}"/>`;

        return { shape, ways: [{ path: `M${line}`, width: tip }] };
    }

    /** Draw a line below the words, and back again under most of it. */
    underline(words: Box): Stroke {
        // bow the line a little, and turn back at its end
        const left = BLEED + words.x + this.#between(-5, 1);
        const right = BLEED + words.x + words.width + this.#between(1, 7);
        const base = BLEED + words.y + words.height + this.#between(1, 3);
        const points = [
            { x: left, y: base + this.#between(-1, 1) },
            { x: (left + right) / 2, y: base + this.#between(-2, 0) },
            { x: right, y: base + this.#between(-1.5, 0.5) },
            { x: (left + right) / 2, y: base + this.#between(2.5, 4) },
            { x: left + (right - left) * this.#between(0.1, 0.4), y: base + this.#between(4, 6) },
        ];

        return this.#line(points);
    }

    /** Draw a ring around an element in one of the hand's ways. */
    ring(width: number, height: number, kind: (typeof RINGS)[number]): readonly Stroke[] {
        return kind === "box" ? this.#sides(width, height) : [this.#loop(width, height, kind)];
    }

    /** Draw the four sides of a box one by one, each a little past its corners. */
    #sides(width: number, height: number): readonly Stroke[] {
        // stand the corners a little off
        const corner = (x: number, y: number) => ({
            x: BLEED + x * width + (x * 2 - 1) * this.#between(2, 7),
            y: BLEED + y * height + (y * 2 - 1) * this.#between(2, 7),
        });
        const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];

        // run each side past both, bowed in the middle
        return corners.map((from, index) => {
            // find the way to the next corner
            const to = corners[(index + 1) % corners.length] ?? from;
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            const way = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
            const over = [this.#between(0, 5), this.#between(1, 6)] as const;
            const bow = this.#between(-2, 2);

            return this.#line([
                { x: from.x - way.x * over[0], y: from.y - way.y * over[0] },
                {
                    x: (from.x + to.x) / 2 - way.y * bow,
                    y: (from.y + to.y) / 2 + way.x * bow,
                },
                { x: to.x + way.x * over[1], y: to.y + way.y * over[1] },
            ]);
        });
    }

    /** Walk around a rounded box from anywhere, either way, a bit over once or as its kind. */
    #loop(width: number, height: number, kind: "loop" | "twice" | "open"): Stroke {
        // pick where it starts, which way it goes, and how far
        const middle = { x: BLEED + width / 2, y: BLEED + height / 2 };
        const start = this.#between(-Math.PI, Math.PI);
        const way = this.#sign();
        const further = {
            loop: this.#between(0.2, 0.9),
            twice: Math.PI * 2 - this.#between(0.2, 1.4),
            open: -this.#between(0.12, 0.3),
        }[kind];
        const turns = Math.PI * 2 + further;

        // shape the box: its corners, its lean, and two slow waves
        const size = width * height < WASH ? ROUNDING : AREA_ROUNDING;
        const { least, most } = height > LINE ? size : LINE_ROUNDING;
        const rounding = this.#between(least, most);
        const lean = this.#between(-2, 2);
        const waves = [this.#between(0, Math.PI * 2), this.#between(0, Math.PI * 2)] as const;
        const [near, far] =
            this.#sign() < 0
                ? [this.#between(1, 3), this.#between(6, 8)]
                : [this.#between(6, 8), this.#between(1, 3)];
        const steps = Math.round((turns / (Math.PI * 2)) * 26);
        const points = Array.from({ length: steps + 1 }, (_, index) => {
            // drift from the start's distance to the end's
            const share = index / steps;
            const angle = start + way * turns * share;
            const wave = Math.sin(angle + waves[0]) + Math.sin(2 * angle + waves[1]) * 0.7;
            const reach = near + (far - near) * share + wave + this.#between(-0.5, 0.5);
            const across = Math.sign(Math.cos(angle)) * Math.abs(Math.cos(angle)) ** rounding;
            const down = Math.sign(Math.sin(angle)) * Math.abs(Math.sin(angle)) ** rounding;

            return {
                x: middle.x + across * (width / 2 + reach),
                y: middle.y + down * (height / 2 + reach) + across * lean,
            };
        });

        return this.#line(points);
    }

    /** Draw a line through points with the pen, pressed a little differently each time. */
    #line(points: readonly Point[]): Stroke {
        const width = this.#between(2.8, 3.9);

        return { path: `M${Marker.#curve(this.#again(points))}`, width };
    }

    /** Draw one swipe: slanted ends, and long edges that waver and bow together. */
    #swipe({ x, y, width, height }: Box, slant: number, ink: number): string {
        // walk along both edges at once
        const count = Math.max(2, Math.round(width / STEP));
        const tilt = this.#between(-1.2, 1.2);
        const bow = this.#between(-1.2, 1.2);
        const levels = Array.from({ length: count + 1 }, (_, index) => {
            const share = index / count;

            return { share, off: tilt * (share - 0.5) + bow * Math.sin(share * Math.PI) };
        });
        const edge = (top: number, lean: number) =>
            levels.map(({ share, off }) => ({
                x: x + lean + width * share,
                y: top + off + this.#between(-0.6, 0.6),
            }));

        // close them with the slant of the tip
        const upper = Marker.#curve(edge(y, slant));
        const lower = Marker.#curve(edge(y + height, 0).toReversed());

        return `<path stroke="#000" stroke-width="1.5" stroke-linejoin="round" opacity="${ink.toFixed(2)}" d="M${upper}L${lower}Z"/>`;
    }

    /** Take one of two ways at random, -1 or 1. */
    #sign(): number {
        return this.#between(0, 1) < 0.5 ? -1 : 1;
    }

    /** Take the next random number in a range. */
    #between(low: number, high: number): number {
        // step a counter and mix its bits, as Mulberry32 does, so alike seeds draw unlike strokes
        this.#state = (this.#state + 0x6d2b79f5) >>> 0;
        let mix = Math.imul(this.#state ^ (this.#state >>> 15), this.#state | 1);
        mix ^= mix + Math.imul(mix ^ (mix >>> 7), mix | 61);

        return low + (((mix ^ (mix >>> 14)) >>> 0) / 2 ** 32) * (high - low);
    }

    /** Write a smooth path through points, without its first command. */
    static #curve(points: readonly Point[]): string {
        const write = ({ x, y }: Point) => `${x.toFixed(1)} ${y.toFixed(1)}`;

        return points
            .map((point, index) => {
                // start at the first point
                const last = points[index - 1];
                if (last === undefined) {
                    return write(point);
                }

                // lead in and out along the neighbours
                const before = points[index - 2] ?? last;
                const after = points[index + 1] ?? point;
                const out = {
                    x: last.x + (point.x - before.x) / 6,
                    y: last.y + (point.y - before.y) / 6,
                };
                const into = {
                    x: point.x - (after.x - last.x) / 6,
                    y: point.y - (after.y - last.y) / 6,
                };

                return `C${write(out)} ${write(into)} ${write(point)}`;
            })
            .join("");
    }

    /** Take the points of a line drawn again: its corners stay, and its long stretches drift. */
    #again(points: readonly Point[]): readonly Point[] {
        // leave the drawing at rest
        const tremor = this.#tremor;
        if (tremor === undefined) {
            return points;
        }

        // drift in two waves, each as long as it comes
        const waves = DRIFTS.map((height) => ({
            height,
            start: tremor.#between(0, Math.PI * 2),
            turn: tremor.#between(DRIFT_TURN.least, DRIFT_TURN.most),
        }));

        return points.map((point, index) => {
            // find the way through the point, and how much it turns there
            const before = points[index - 1] ?? point;
            const after = points[index + 1] ?? point;
            const length = Math.max(1, Math.hypot(after.x - before.x, after.y - before.y));
            const way = { x: (after.x - before.x) / length, y: (after.y - before.y) / length };
            const isEnd = before === point || after === point;
            const turn = isEnd ? 0 : turnOf(before, point, after);
            const calm = 1 - Math.min(1, turn / CORNER) * CORNER_CALM;

            // drift across it, and run early or late at both ends
            const drift = waves.reduce(
                (sum, wave) => sum + wave.height * Math.sin(wave.start + wave.turn * index),
                0,
            );
            const across = drift * calm;
            const along = isEnd ? tremor.#between(-OVERRUN, OVERRUN) : 0;

            return {
                x: point.x - way.y * across + way.x * along,
                y: point.y + way.x * across + way.y * along,
            };
        });
    }

    /** Draw a fill along its ways in a CSS image, a little further in each drawing. */
    static #image(width: number, height: number, { shape, ways }: Fill): string {
        // cut each drawing off at its own edges
        const across = width + 2 * BLEED;
        const size = `height="${String(height + 2 * BLEED)}"`;
        const drawings = Array.from({ length: COATS }, (_, frame) => {
            // go down each way in turn
            const done = (frame / (COATS - 1)) * ways.length;
            const trail = ways
                .map(({ path, width: tip }, index) => ({ path, tip, share: done - index }))
                .filter(({ share }) => share > 0)
                .map(
                    ({ path, tip, share }) =>
                        `<path fill="none" stroke="#fff" stroke-width="${tip.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" pathLength="1" stroke-dasharray="${Math.min(1, share).toFixed(3)} 2" d="${path}"/>`,
                );

            // show the fill where the tip has been
            const mask = `way${String(frame)}`;

            return `<svg x="${String(across * frame)}" width="${String(across)}" ${size}><mask id="${mask}" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">${trail.join("")}</mask><use href="#fill" mask="url(#${mask})"/></svg>`;
        });

        // put them side by side
        const image = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(across * COATS)}" ${size}><defs><g id="fill">${shape}</g></defs>${drawings.join("")}</svg>`;

        return `url("data:image/svg+xml,${encodeURIComponent(image)}")`;
    }
}

/** Measure how much a line turns at a point, in radians. */
function turnOf(before: Point, point: Point, after: Point): number {
    // compare the ways in and out
    const into = Math.atan2(point.y - before.y, point.x - before.x);
    const out = Math.atan2(after.y - point.y, after.x - point.x);
    const turn = Math.abs(out - into);

    return Math.min(turn, Math.PI * 2 - turn);
}
