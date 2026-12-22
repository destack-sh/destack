import type { CanvasPen, CanvasPoint } from "./state.ts";

/** How far each point stays behind the pen, of the way there, 0.5 smoothing a hand's jitter. */
const STREAMLINE = 0.5;

/** How fast a simulated pressure follows the pen's speed, per point. */
const PRESSURE_RATE = 0.275;

/** Each pen's width in lines, its thinning and its taper, as common whiteboard pens draw. */
const PENS = {
    // ink two lines wide, thinned by pressure, each end tapered over two pen sizes
    ink: { width: 2, thinning: 0.6, taper: 2 },
    // a highlighter four times as wide, even under any pressure, with round untapered ends
    highlighter: { width: 8, thinning: 0, taper: 0 },
} as const satisfies Record<CanvasPen, { width: number; thinning: number; taper: number }>;

/** The share of its radius a pen keeps at the tip of a taper, so each end stays visible. */
const TIP = 0.15;

/** The points around each round end of the outline, 8 reading as round at pen sizes. */
const CAP_STEPS = 8;

/** A pen drawing freehand strokes: a size, thinned by pressure, with tapered ends. */
export class Ink {
    /** The pen's width at half pressure. */
    readonly size: number;
    /** How much pressure thins the pen, 0 keeping its size. */
    readonly thinning: number;
    /** The distance in pen sizes over which each end tapers, 0 for flat ends. */
    readonly taper: number;

    /** Make a pen of a kind for lines of a width. */
    constructor(line: number, pen: CanvasPen) {
        // take the pen's width, thinning and taper
        const { width, thinning, taper } = PENS[pen];
        this.size = line * width;
        this.thinning = thinning;
        this.taper = taper;
    }

    /** Read the outline a stroke's points leave, as x, y and pressure triples. */
    outline(points: readonly number[]): readonly CanvasPoint[] {
        // read each point's pressure and radius
        const pressed = this.#pressed(points);
        if (pressed.length === 0) {
            return [];
        }
        const radii = this.#radii(pressed);

        // draw a dot for a single point
        const [first] = pressed;
        if (first === undefined || pressed.length === 1) {
            return capOf(first ?? { x: 0, y: 0 }, { x: 1, y: 0 }, radii[0] ?? 0, true);
        }

        // offset each point along its normal to both sides
        const left: CanvasPoint[] = [];
        const right: CanvasPoint[] = [];
        for (let i = 0; i < pressed.length; i++) {
            const normal = normalAt(pressed, i);
            const point = pressed[i] ?? first;
            const radius = radii[i] ?? 0;
            left.push({ x: point.x + normal.x * radius, y: point.y + normal.y * radius });
            right.push({ x: point.x - normal.x * radius, y: point.y - normal.y * radius });
        }

        // close it with a round cap at each end
        const last = pressed.at(-1) ?? first;
        const end = capOf(last, normalAt(pressed, pressed.length - 1), radii.at(-1) ?? 0, false);
        const start = capOf(first, normalAt(pressed, 0), radii[0] ?? 0, false).map((point) => ({
            x: 2 * first.x - point.x,
            y: 2 * first.y - point.y,
        }));

        return [...left, ...end, ...right.toReversed(), ...start];
    }

    /** Ease a point toward the pen, from the point before it. */
    static ease(from: CanvasPoint, pen: CanvasPoint): CanvasPoint {
        return {
            x: from.x + (pen.x - from.x) * (1 - STREAMLINE),
            y: from.y + (pen.y - from.y) * (1 - STREAMLINE),
        };
    }

    /** Read each point with its pressure, simulated from speed without one. */
    #pressed(points: readonly number[]): (CanvasPoint & { readonly pressure: number })[] {
        // read whether the device reports pressure: a mouse reports one value throughout
        const pressures = new Set<number>();
        for (let i = 2; i < points.length; i += 3) {
            pressures.add(points[i] ?? 0);
        }
        const isPressed = pressures.size > 1;

        // read each point's pressure
        const pressed: (CanvasPoint & { readonly pressure: number })[] = [];
        for (let i = 0; i + 2 < points.length; i += 3) {
            const at = { x: points[i] ?? 0, y: points[i + 1] ?? 0 };
            const pressure = points[i + 2] ?? 0;
            const previous = pressed.at(-1);

            // start where the pen went down, at half pressure without a stylus
            if (previous === undefined) {
                pressed.push({ ...at, pressure: isPressed ? pressure : 0.5 });
            }
            // simulate pressure from speed: a fast pen presses lighter
            else {
                const step = Math.hypot(at.x - previous.x, at.y - previous.y);
                const speed = Math.min(1, step / this.size);
                const change = (1 - speed - previous.pressure) * speed * PRESSURE_RATE;
                pressed.push({
                    ...at,
                    pressure: isPressed ? pressure : previous.pressure + change,
                });
            }
        }

        return pressed;
    }

    /** Read each point's radius from its pressure, tapered near both ends. */
    #radii(points: readonly (CanvasPoint & { readonly pressure: number })[]): number[] {
        // measure the distance along the stroke to each point
        const along = [0];
        for (let i = 1; i < points.length; i++) {
            const from = points[i - 1];
            const to = points[i];
            const step =
                from === undefined || to === undefined
                    ? 0
                    : Math.hypot(to.x - from.x, to.y - from.y);
            along.push((along.at(-1) ?? 0) + step);
        }
        const length = along.at(-1) ?? 0;
        const taper = this.size * this.taper;
        const eased = (distance: number) =>
            taper === 0 ? 1 : easeOut(Math.min(1, distance / taper));

        // thin by pressure, then ease to a point over each end's taper
        return points.map((point, index) => {
            // thin the half width by pressure, and ease it by distance from either end
            const thinned = (this.size / 2) * (1 - this.thinning * (1 - point.pressure * 2) * 0.5);
            const distance = along[index] ?? 0;
            const fromStart = eased(distance);
            const fromEnd = eased(length - distance);

            return thinned * Math.max(TIP, Math.min(fromStart, fromEnd));
        });
    }

    /** Measure how far a stroke gets from where it starts. */
    static extent(points: readonly number[]): number {
        let farthest = 0;
        for (let i = 0; i + 1 < points.length; i += 3) {
            farthest = Math.max(farthest, Math.hypot(points[i] ?? 0, points[i + 1] ?? 0));
        }

        return farthest;
    }

    /** Keep the points of a stroke a line through its kept ones misses by more than a tolerance. */
    static simplify(points: readonly number[], tolerance: number): number[] {
        // keep both ends, then each farthest point of a span that misses its line by too much
        const count = points.length / 3;
        const isKept = new Uint8Array(count);
        isKept[0] = 1;
        isKept[count - 1] = 1;
        const spans: [number, number][] = [[0, count - 1]];
        for (let span = spans.pop(); span !== undefined; span = spans.pop()) {
            // find the point farthest from the span's line
            const [first, last] = span;
            let farthest = -1;
            let distance = tolerance;
            for (let index = first + 1; index < last; index += 1) {
                const away = offLine(points, index, first, last);
                if (away > distance) {
                    farthest = index;
                    distance = away;
                }
            }

            // keep it, and look at the spans on either side
            if (farthest !== -1) {
                isKept[farthest] = 1;
                spans.push([first, farthest], [farthest, last]);
            }
        }

        // copy the kept points with their pressures
        return points.filter((_value, index) => isKept[Math.floor(index / 3)] === 1);
    }

    /** Write an outline as a closed path of curves through its points' middles. */
    static path(outline: readonly CanvasPoint[]): string {
        // start between the first two points, then curve through each point to the next middle
        const count = outline.length;
        if (count < 2) {
            return "";
        }
        const middle = (i: number): CanvasPoint => {
            const from = outline[i % count] ?? { x: 0, y: 0 };
            const to = outline[(i + 1) % count] ?? from;

            return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        };
        const start = middle(0);
        const parts = [`M ${round(start.x)} ${round(start.y)}`];
        for (let i = 1; i <= count; i++) {
            const point = outline[i % count] ?? start;
            const next = middle(i);
            parts.push(`Q ${round(point.x)} ${round(point.y)} ${round(next.x)} ${round(next.y)}`);
        }

        return `${parts.join(" ")} Z`;
    }
}

/** Measure how far a stroke's point lies from the line between two of its points. */
function offLine(points: readonly number[], index: number, first: number, last: number): number {
    // read the three points
    const x = points[index * 3] ?? 0;
    const y = points[index * 3 + 1] ?? 0;
    const startX = points[first * 3] ?? 0;
    const startY = points[first * 3 + 1] ?? 0;
    const endX = points[last * 3] ?? 0;
    const endY = points[last * 3 + 1] ?? 0;

    // take the distance to the line, or to its start where both ends meet
    const lineX = endX - startX;
    const lineY = endY - startY;
    const length = Math.hypot(lineX, lineY);
    const cross = Math.abs(lineX * (startY - y) - lineY * (startX - x));

    return length === 0 ? Math.hypot(x - startX, y - startY) : cross / length;
}

/** Read the unit normal of a stroke at a point, from its neighbours. */
function normalAt(points: readonly CanvasPoint[], index: number): CanvasPoint {
    // turn the direction between the neighbours a quarter, at unit length
    const before = points[Math.max(0, index - 1)] ?? { x: 0, y: 0 };
    const after = points[Math.min(points.length - 1, index + 1)] ?? before;
    const dx = after.x - before.x;
    const dy = after.y - before.y;
    const length = Math.hypot(dx, dy) || 1;

    return { x: -dy / length, y: dx / length };
}

/** Read the points of a round cap around a centre, from one side of the normal to the other. */
function capOf(
    centre: CanvasPoint,
    normal: CanvasPoint,
    radius: number,
    isWhole: boolean,
): CanvasPoint[] {
    // turn from the normal's side through the front, half a turn, or a whole one for a dot
    const start = Math.atan2(normal.y, normal.x);
    const turn = isWhole ? 2 * Math.PI : -Math.PI;
    const steps = isWhole ? CAP_STEPS * 2 : CAP_STEPS;
    const points: CanvasPoint[] = [];
    for (let step = 1; step < steps; step++) {
        const angle = start + (turn * step) / steps;
        points.push({
            x: centre.x + Math.cos(angle) * radius,
            y: centre.y + Math.sin(angle) * radius,
        });
    }

    return points;
}

/** Ease a share from 0 to 1, fast first. */
function easeOut(share: number): number {
    return 1 - (1 - share) * (1 - share);
}

/** Write a coordinate to two decimals, enough below a pixel. */
function round(value: number): string {
    return String(Math.round(value * 100) / 100);
}
