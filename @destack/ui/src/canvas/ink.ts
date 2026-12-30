import type { CanvasPen, CanvasPoint } from "./state.ts";

/** How fast a simulated pressure follows the pen's speed, per frame of a 60 Hz mouse. */
const PRESSURE_RATE = 0.275;

/** The milliseconds of a frame at 60 Hz, which the pressure's rate counts in. */
export const FRAME_TIME = 1000 / 60;

/** The least milliseconds between two points, as a 1,000 Hz mouse reads them. */
const SAMPLE_TIME = 1;

/** The cutoff that smooths a still hand in Hz, which leaves a tremor of 8 to 12 Hz out. */
const STILL_CUTOFF = 2;

/** The Hz the cutoff rises for each pixel a second, 1 / 2π0.1 = 1.6 px behind the pen. */
const SPEED_CUTOFF = 0.1;

/** The cutoff that smooths the pen's speed in Hz, a time constant of one frame at 60 Hz. */
const SPEED_SMOOTHING = 10;

/** The most screen pixels a stroke strays from the drawn one, half a pixel showing none. */
const STROKE_DISTANCE = 0.5;

/** The most a stroke's pressure strays from the drawn one, 3 % of a pen's width. */
const STROKE_PRESSURE = 0.1;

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

    /** Read the outline of x, y and pressure triples, tapered at the end once the pen is up. */
    outline(points: readonly number[], isDrawing = false): readonly CanvasPoint[] {
        // read each point's pressure and radius
        const pressed = this.#pressed(points);
        const radii = this.#radii(pressed, isDrawing);

        // draw a dot for a single point, untapered
        return Ink.ribbon(pressed, pressed.length === 1 ? [this.size / 2] : radii);
    }

    /** Read the outline of a line with a radius at each of its points, round at both ends. */
    static ribbon(points: readonly CanvasPoint[], radii: readonly number[]): CanvasPoint[] {
        // draw a dot for a single point
        const [first] = points;
        if (first === undefined) {
            return [];
        }
        if (points.length === 1) {
            return capOf(first, { x: 1, y: 0 }, radii[0] ?? 0, true);
        }

        // offset each point along its normal to both sides, round where the line turns back
        const left: CanvasPoint[] = [];
        const right: CanvasPoint[] = [];
        for (let i = 0; i < points.length; i++) {
            const point = points[i] ?? first;
            const radius = radii[i] ?? 0;
            const isTurning = turnsBack(points, i);
            const normal = isTurning
                ? normalAt([points[i - 1] ?? first, point], 1)
                : normalAt(points, i);
            const turned = isTurning ? capOf(point, normal, radius, false) : [];
            left.push({ x: point.x + normal.x * radius, y: point.y + normal.y * radius });
            left.push(...turned);
            right.push({ x: point.x - normal.x * radius, y: point.y - normal.y * radius });
            right.push(...turned.toReversed());
        }

        // close it with a round cap at each end
        const last = points.at(-1) ?? first;
        const end = capOf(last, normalAt(points, points.length - 1), radii.at(-1) ?? 0, false);
        const start = capOf(first, normalAt(points, 0), radii[0] ?? 0, false).map((point) => ({
            x: 2 * first.x - point.x,
            y: 2 * first.y - point.y,
        }));

        return [...left, ...end, ...right.toReversed(), ...start];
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
    #radii(
        points: readonly (CanvasPoint & { readonly pressure: number })[],
        isDrawing: boolean,
    ): number[] {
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
            const fromEnd = isDrawing ? 1 : eased(length - distance);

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

/** One point the pen was at. */
export interface InkSample extends CanvasPoint {
    /** The milliseconds since the point before it. */
    readonly elapsed: number;
    /** The pressure from 0 to 1, null for a device without one. */
    readonly pressure: number | null;
}

/** A point of a stroke with its pressure. */
type InkPoint = CanvasPoint & { readonly pressure: number };

/** Smooths a pen's points by time: a slow, shaky hand strongly, a fast one hardly. */
class InkFilter {
    /** The screen pixels in a canvas pixel. */
    readonly #zoom: number;
    /** Where the pen is. */
    #pen: CanvasPoint;
    /** The last smoothed point. */
    #last: CanvasPoint;
    /** The pen's smoothed velocity in screen pixels a second. */
    #velocity: CanvasPoint = { x: 0, y: 0 };

    /** Start where the pen goes down, at a zoom. */
    constructor(zoom: number, pen: CanvasPoint) {
        this.#zoom = zoom;
        this.#pen = pen;
        this.#last = pen;
    }

    /** The pen's smoothed speed in screen pixels a second. */
    get speed(): number {
        return Math.hypot(this.#velocity.x, this.#velocity.y);
    }

    /** Smooth the pen's next point, some milliseconds after the one before. */
    next(pen: CanvasPoint, elapsed: number): CanvasPoint {
        // smooth the velocity
        const time = Math.max(SAMPLE_TIME, elapsed);
        const turning = smoothing(SPEED_SMOOTHING, time);
        const perSecond = (this.#zoom * 1000) / time;
        this.#velocity = {
            x: mix(this.#velocity.x, (pen.x - this.#pen.x) * perSecond, turning),
            y: mix(this.#velocity.y, (pen.y - this.#pen.y) * perSecond, turning),
        };

        // smooth the point, less the faster the pen moves
        const following = smoothing(STILL_CUTOFF + SPEED_CUTOFF * this.speed, time);
        this.#pen = pen;
        this.#last = {
            x: mix(this.#last.x, pen.x, following),
            y: mix(this.#last.y, pen.y, following),
        };

        return this.#last;
    }
}

/** A stroke under the pen: its points, smoothed by time and thinned as the pen moves. */
export class InkStroke {
    /** The screen pixels in a canvas pixel. */
    readonly #zoom: number;
    /** The filter of its points. */
    readonly #filter: InkFilter;
    /** The pen's size, twice of which its points stay within. */
    readonly #size: number;
    /** The points of the stroke so far, as x, y and pressure triples. */
    readonly #points: number[];
    /** The smoothed points after the last of them. */
    #open: InkPoint[] = [];
    /** Where the pen is. */
    #pen: InkSample;
    /** The last smoothed point. */
    #last: InkPoint;

    /** Start a stroke where the pen goes down, at a zoom. */
    constructor(ink: Ink, zoom: number, pen: InkSample) {
        // follow the pen from where it went down
        this.#zoom = zoom;
        this.#filter = new InkFilter(zoom, pen);
        this.#size = ink.size;
        this.#pen = pen;
        this.#last = { x: pen.x, y: pen.y, pressure: pen.pressure ?? 0.5 };

        // start with the point where the pen went down
        this.#points = [this.#last.x, this.#last.y, this.#last.pressure];
    }

    /** Follow the pen to its next point, returning the point before it if the stroke adds it. */
    move(pen: InkSample): CanvasPoint | undefined {
        // smooth the point
        const last = this.#last;
        const { x, y } = this.#filter.next(pen, pen.elapsed);

        // simulate the pressure from the speed: a fast pen presses lighter
        const across = (this.#filter.speed / this.#zoom) * (FRAME_TIME / 1000);
        const pace = Math.min(1, across / this.#size);
        const frames = Math.max(SAMPLE_TIME, pen.elapsed) / FRAME_TIME;
        const pressing = 1 - (1 - pace * PRESSURE_RATE) ** frames;
        const pressure = pen.pressure ?? mix(last.pressure, 1 - pace, pressing);
        const next = { x, y, pressure };

        // add the last point once a line past it strays from the points between
        const isCorner = this.#open.length > 0 && !this.#isStraight(next);
        if (isCorner) {
            this.#points.push(last.x, last.y, last.pressure);
            this.#open = [];
        }
        this.#open.push(next);
        this.#last = next;
        this.#pen = pen;

        return isCorner ? last : undefined;
    }

    /** Read the stroke's points up to the pen, then to where the browser expects it. */
    points(ahead: readonly CanvasPoint[] = []): number[] {
        // leave out the last points at the pen, as so short a line has no direction
        const { pressure } = this.#last;
        const open = this.#open.length === 0 ? [] : [this.#last.x, this.#last.y, pressure];
        const points = [...this.#points, ...open];
        while (points.length > 0 && this.#isAtPen(points)) {
            points.length -= 3;
        }

        // end at the pen, or read a dot alone where it did not move
        const tip = points.length === 0 ? [this.#pen] : [this.#pen, ...ahead];
        points.push(...tip.flatMap(({ x, y }) => [x, y, pressure]));

        return points.map((value) => Math.round(value * 100) / 100);
    }

    /** Check whether the last of some points shows at the place of the pen. */
    #isAtPen(points: readonly number[]): boolean {
        const [x = 0, y = 0] = points.slice(-3);

        return Math.hypot(this.#pen.x - x, this.#pen.y - y) * this.#zoom < STROKE_DISTANCE;
    }

    /** Check whether a line from the stroke's last point to the next one stays on those between. */
    #isStraight(next: InkPoint): boolean {
        // read the line, no longer than twice the pen's size so that its ends taper
        const [startX = 0, startY = 0, startPressure = 0] = this.#points.slice(-3);
        const x = next.x - startX;
        const y = next.y - startY;
        const length = Math.hypot(x, y);
        if (length > this.#size * 2) {
            return false;
        }

        // compare each point with the line where it passes
        return this.#open.every((point) => {
            // find where the line passes the point
            const away = { x: point.x - startX, y: point.y - startY };
            const along =
                length === 0
                    ? 0
                    : Math.min(1, Math.max(0, (away.x * x + away.y * y) / (length * length)));

            // compare its distance and its pressure
            const distance = Math.hypot(away.x - along * x, away.y - along * y);
            const pressure = mix(startPressure, next.pressure, along);

            return (
                distance <= STROKE_DISTANCE / this.#zoom &&
                Math.abs(point.pressure - pressure) <= STROKE_PRESSURE
            );
        });
    }
}

/** Read the share of the way a filter of a cutoff in Hz goes in some milliseconds. */
function smoothing(cutoff: number, time: number): number {
    return 1 - Math.exp((-2 * Math.PI * cutoff * time) / 1000);
}

/** Go a share of the way from one value to another. */
function mix(from: number, to: number, share: number): number {
    return from + (to - from) * share;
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

/** Report whether a stroke turns back at a point, by more than a quarter turn. */
function turnsBack(points: readonly CanvasPoint[], index: number): boolean {
    // read the points beside it, which an end lacks
    const before = points[index - 1];
    const point = points[index];
    const after = points[index + 1];
    if (before === undefined || point === undefined || after === undefined) {
        return false;
    }

    // compare the directions in and out
    const across = (point.x - before.x) * (after.x - point.x);
    const down = (point.y - before.y) * (after.y - point.y);

    return across + down < 0;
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
