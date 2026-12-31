/** The pixels a marker's strokes may run past the element on each side. */
export const BLEED = 14;

/** The attribute of a highlighted element, which the site's stylesheet draws. */
const HIGHLIGHT = "data-highlight";

/** The height one swipe covers, about a line of text. */
const LINE_HEIGHT = 24;

/** The pixels a swipe runs over a line above and below. */
const LAP = 2;

/** The pixels the chisel tip leans, which slants both ends of a swipe. */
const SLANT = 5;

/** The pixels between the points an edge wavers at, about a wrist's movement. */
const STEP = 46;

/** The ink of a swipe, and of the stretch gone over again, as shares. */
const INK = { first: 0.72, again: 0.5, end: 0.3 } as const;

/** How round a ring's corners are, from 0 for a box to 1 for an ellipse. */
const ROUNDING = 0.24;

/** How round a ring around a single line of text is. */
const LINE_ROUNDING = 0.55;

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

/** The strokes drawn on each element, by what they were drawn for. */
const DRAWN = new WeakMap<Element, string>();

/** A marker in one hand's motion: the same seed draws the same strokes. */
export class Marker {
    /** The state of the hand's random motion. */
    #state: number;

    /** Take up a marker, its motion hashed from a seed. */
    constructor(seed: string) {
        this.#state = new TextEncoder()
            .encode(seed)
            .reduce((state, byte) => Math.imul(state ^ byte, 0x01000193) >>> 0, 0x811c9dc5);
    }

    /** Highlight an element: a few bare words with a fill behind, the rest with a ring around. */
    static draw(element: Element, seed: string): void {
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
        const key = [seed, width, height, words.x, words.width].map(String).join(" ");
        const isKept =
            !(element instanceof HTMLElement) || element.style.getPropertyValue("--marker") !== "";
        if (isKept && element.hasAttribute(HIGHLIGHT) && DRAWN.get(element) === key) {
            return;
        }
        DRAWN.set(element, key);

        // draw the strokes at its size
        const stroke = Marker.#isRinged(element) ? "around" : "behind";
        const marker = new Marker(seed);
        const image =
            stroke === "around" ? marker.ring(width, height) : marker.fill(width, height, words);
        if (element instanceof HTMLElement) {
            element.style.setProperty("--marker", image);
        }

        // show them
        element.setAttribute(HIGHLIGHT, stroke);
    }

    /** Clear the highlight of an element. */
    static clear(element: Element): void {
        element.removeAttribute(HIGHLIGHT);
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
        const isFilled = getComputedStyle(element).backgroundColor !== TRANSPARENT;

        return isFilled || height > LINE || width > PHRASE;
    }

    /** Swipe a chisel tip over the words of an element, once for each line, as a CSS image. */
    fill(width: number, height: number, words: Box): string {
        // swipe over each line, tilted a little
        const count = Math.max(1, Math.round(words.height / LINE_HEIGHT));
        const line = words.height / count;
        const swipes = Array.from({ length: count }, (_, index) => {
            // cover the line, a little past the words
            const swipe = {
                x: BLEED + words.x + this.#between(-7, -4),
                y: BLEED + words.y + line * index - LAP,
                width: words.width + this.#between(9, 13),
                height: line + 2 * LAP,
            };

            // go over a stretch again, a little off, and rest at the end
            const share = this.#between(0.35, 0.6);
            const again = {
                ...swipe,
                x: swipe.x + swipe.width * this.#between(0.04, 1 - share),
                y: swipe.y + this.#between(1.5, 3.5),
                width: swipe.width * share,
            };
            const end = { ...swipe, x: swipe.x + swipe.width - SLANT, width: SLANT };

            return [
                this.#swipe(swipe, INK.first),
                this.#swipe(again, INK.again),
                this.#swipe(end, INK.end),
            ].join("");
        });

        return Marker.#image(width, height, swipes.join(""));
    }

    /** Draw a ring around an element whose end runs past its start, as a CSS image. */
    ring(width: number, height: number): string {
        // walk around a rounded box from the upper left, a little further than once
        const middle = { x: BLEED + width / 2, y: BLEED + height / 2 };
        const start = this.#between(-2.6, -2.1);
        const turns = Math.PI * 2 + this.#between(0.25, 0.5);
        const steps = 26;
        const rounding = height > LINE ? ROUNDING : LINE_ROUNDING;
        const points = Array.from({ length: steps + 1 }, (_, index) => {
            // drift outwards, so the end passes beside the start
            const angle = start + (turns * index) / steps;
            const reach = 2 + (index / steps) * 6 + this.#between(-1, 1);
            const across = Math.sign(Math.cos(angle)) * Math.abs(Math.cos(angle)) ** rounding;
            const down = Math.sign(Math.sin(angle)) * Math.abs(Math.sin(angle)) ** rounding;

            return {
                x: middle.x + across * (width / 2 + reach),
                y: middle.y + down * (height / 2 + reach),
            };
        });

        return Marker.#image(
            width,
            height,
            `<path fill="none" stroke="#000" stroke-width="3.5" stroke-linecap="round" d="M${Marker.#curve(points)}"/>`,
        );
    }

    /** Draw one swipe: slanted ends, and long edges that waver and bow together. */
    #swipe({ x, y, width, height }: Box, ink: number): string {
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
        const upper = Marker.#curve(edge(y, SLANT));
        const lower = Marker.#curve(edge(y + height, 0).toReversed());

        return `<path stroke="#000" stroke-width="1.5" stroke-linejoin="round" opacity="${String(ink)}" d="M${upper}L${lower}Z"/>`;
    }

    /** Take the next random number in a range. */
    #between(low: number, high: number): number {
        // step a linear congruential generator, with the constants of Numerical Recipes
        this.#state = (Math.imul(this.#state, 1_664_525) + 1_013_904_223) >>> 0;

        return low + (this.#state / 2 ** 32) * (high - low);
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

    /** Wrap shapes as a CSS image as large as the element with its bleed. */
    static #image(width: number, height: number, shapes: string): string {
        const size = `width="${String(width + 2 * BLEED)}" height="${String(height + 2 * BLEED)}"`;
        const image = `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${shapes}</svg>`;

        return `url("data:image/svg+xml,${encodeURIComponent(image)}")`;
    }
}
