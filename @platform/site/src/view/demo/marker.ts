/** The pixels a marker's strokes may run past the element on each side. */
export const BLEED = 14;

/** The attribute of a highlighted element, which the site's stylesheet draws. */
const HIGHLIGHT = "data-highlight";

/** The height of a marker's felt tip, in pixels. */
const TIP = 21;

/** The pixels between one stroke and the next, less than the tip, so strokes lap. */
const PITCH = 16;

/** The pixels between the points an edge wavers at, about a wrist's movement. */
const STEP = 46;

/** The bristles of a tip: how far each is off the middle, how wide and how inky, as shares. */
const BRISTLES = [
    { off: 0, width: 0.72, ink: 0.55 },
    { off: -0.36, width: 0.24, ink: 0.4 },
    { off: 0.36, width: 0.24, ink: 0.4 },
    { off: -0.14, width: 0.12, ink: 0.35 },
    { off: 0.2, width: 0.1, ink: 0.35 },
] as const;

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
        const box = element.getBoundingClientRect();
        const width = element instanceof HTMLElement ? element.offsetWidth : box.width;
        const height = element instanceof HTMLElement ? element.offsetHeight : box.height;

        // keep the strokes drawn at this size
        const key = `${seed} ${String(width)} ${String(height)}`;
        if (element.hasAttribute(HIGHLIGHT) && DRAWN.get(element) === key) {
            return;
        }
        DRAWN.set(element, key);

        // draw the strokes at its size
        const isFilled = getComputedStyle(element).backgroundColor !== TRANSPARENT;
        const stroke = isFilled || height > LINE || width > PHRASE ? "around" : "behind";
        const marker = new Marker(seed);
        const image = stroke === "around" ? marker.ring(width, height) : marker.fill(width, height);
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

    /** Draw strokes back and forth over an element, each at a slant of its own, as a CSS image. */
    fill(width: number, height: number): string {
        // cover the height in strokes that lean to and fro, at least two over a low element
        const count = Math.max(2, Math.ceil(height / PITCH));
        const pitch = height / count;
        const tip = Math.min(TIP, pitch * 1.45);
        const strokes = Array.from({ length: count }, (_, index) => {
            // stop where the hand turns, earlier or later each time
            const middle = BLEED + pitch * (index + 0.5) + this.#between(-1.5, 1.5);
            const lean = this.#between(0.15, 0.45) * pitch * (index % 2 === 0 ? 1 : -1);
            const from = BLEED + this.#between(-10, Math.min(16, width * 0.06));
            const to = BLEED + width + this.#between(-Math.min(26, width * 0.1), 10);

            return this.#stroke({ x: from, y: middle - lean }, { x: to, y: middle + lean }, tip);
        });

        // go over a stretch again
        const start = BLEED + width * this.#between(0.02, 0.35);
        const end = start + width * this.#between(0.3, 0.6);
        const low = BLEED + height * this.#between(0.35, 0.65);
        const again = this.#stroke(
            { x: start, y: low + this.#between(-3, 3) },
            { x: end, y: low + this.#between(-3, 3) },
            tip * 0.8,
        );

        return Marker.#image(width, height, [...strokes, again].join(""));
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

    /** Draw one stroke of the tip along a bowed line, each bristle wavering on its own. */
    #stroke(from: Point, to: Point, tip: number): string {
        // draw every bristle along the same bow
        const count = Math.max(2, Math.round((to.x - from.x) / STEP));
        const bow = this.#between(-2.5, 2.5);
        const drawn = BRISTLES.map(({ off, width, ink }) => {
            // start and stop each bristle a little apart, so the ends fray
            const start = { x: from.x + this.#between(-5, 5), y: from.y + off * tip };
            const end = { x: to.x + this.#between(-7, 7), y: to.y + off * tip };
            const points = Array.from({ length: count + 1 }, (_, index) => {
                const share = index / count;
                const level = start.y + (end.y - start.y) * share;

                return {
                    x: start.x + (end.x - start.x) * share,
                    y: level + bow * Math.sin(share * Math.PI) + this.#between(-0.8, 0.8),
                };
            });
            const size = (tip * width * this.#between(0.88, 1.06)).toFixed(1);

            return `<path fill="none" stroke="#000" stroke-opacity="${String(ink)}" stroke-width="${size}" d="M${Marker.#curve(points)}"/>`;
        });

        return drawn.join("");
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
