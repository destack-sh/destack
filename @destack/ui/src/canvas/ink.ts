import { present } from "@destack/schema";
import type { CanvasPen, CanvasPoint } from "./shape.ts";

/** The milliseconds of a frame at 60 Hz: a pen that moves its size in one presses lightest. */
const FRAME_TIME = 1000 / 60;

/** The screen pixels a pointer is off at most in each direction, read in whole pixels. */
const STEP = 0.5;

/** The screen pixels between two points of a stroke, which show a curve of 4 px round. */
const POINT_DISTANCE = 3;

/** The weights that smooth over 5 screen pixels, which leave a letter 10 px high its size. */
const WEIGHTS: readonly number[] = smoothing(5);

/** The weights that smooth over 10 screen pixels, which flatten the steps of whole pixels. */
const FAR_WEIGHTS: readonly number[] = smoothing(10);

/** The weights that average the pressure over 15 screen pixels, less the farther away. */
const PRESSURE_WEIGHTS: readonly number[] = weightsOf(15, (away) => 16 - away);

/** Each pen's width in lines and its thinning, as common whiteboard pens draw. */
const PENS = {
    // ink two lines wide, thinned by pressure
    ink: { width: 2, thinning: 0.6, tip: "round" },
    // a highlighter four times as wide, even under any pressure
    highlighter: { width: 8, thinning: 0, tip: "chisel" },
} as const satisfies Record<CanvasPen, { width: number; thinning: number; tip: InkTip }>;

/** How far a chisel tip leans, as a share of half its width. */
const LEAN = 0.3;

/** The points around each round end of the outline, 8 reading as round at pen sizes. */
const CAP_STEPS = 8;

/** The tip of a pen: round, or cut flat at an angle. */
type InkTip = "round" | "chisel";

/** A pen drawing freehand strokes: a size, thinned by pressure, with the ends of its tip. */
export class Ink {
    /** The pen's width at half pressure. */
    readonly size: number;
    /** How much pressure thins the pen, 0 keeping its size. */
    readonly thinning: number;
    /** The tip. */
    readonly tip: InkTip;

    /** Make a pen of a kind for lines of a width. */
    constructor(line: number, pen: CanvasPen) {
        // read the pen's width and thinning
        const { width, thinning, tip } = PENS[pen];
        this.size = line * width;
        this.thinning = thinning;
        this.tip = tip;
    }

    /** Read the outline of x, y and pressure triples. */
    outline(points: readonly number[]): readonly CanvasPoint[] {
        // read each point with its pressure
        const pressed: InkPoint[] = [];
        for (let i = 0; i + 2 < points.length; i += 3) {
            pressed.push({
                x: points[i] ?? 0,
                y: points[i + 1] ?? 0,
                pressure: points[i + 2] ?? 0,
            });
        }

        // thin the half width by each point's pressure
        const radii = pressed.map(
            ({ pressure }) => (this.size / 2) * (1 - this.thinning * (0.5 - pressure)),
        );

        return Ink.ribbon(pressed, radii, this.tip);
    }

    /** Read the outline of a line with a radius at each of its points, ending as a tip does. */
    static ribbon(
        points: readonly CanvasPoint[],
        radii: readonly number[],
        tip: InkTip = "round",
    ): CanvasPoint[] {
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

        // close it with the tip at each end
        const close = tip === "round" ? capOf : cutOf;
        const last = points.at(-1) ?? first;
        const end = close(last, normalAt(points, points.length - 1), radii.at(-1) ?? 0, false);
        const start = close(first, normalAt(points, 0), radii[0] ?? 0, false).map((point) => ({
            x: 2 * first.x - point.x,
            y: 2 * first.y - point.y,
        }));

        return [...left, ...end, ...right.toReversed(), ...start];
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

/** A point of a stroke with its pressure. */
type InkPoint = CanvasPoint & { readonly pressure: number };

/** A point the pen was at. */
export interface InkSample extends CanvasPoint {
    /** When it was there, in milliseconds. */
    readonly time: number;
    /** The pressure from 0 to 1, null for a device without one. */
    readonly pressure: number | null;
}

/** A point of a stroke, with a pressure simulated from the speed for a device without one. */
export interface InkStrokePoint extends InkSample {
    /** The pressure from 0 to 1. */
    readonly pressure: number;
}

/** A stroke of a pen: points as far apart as each other, smoothed by those before and after. */
export class InkStroke {
    /** The canvas pixels in a screen pixel, the distance between two places of the pen. */
    readonly #distance: number;
    /** The pen's size. */
    readonly #size: number;
    /** The places along the pen's way, each about a screen pixel from the one before. */
    readonly #way: InkStrokePoint[];
    /** The last points of the pen that are a screen pixel apart, three at most. */
    #pens: readonly InkStrokePoint[];
    /** Where the pen is, less than a screen pixel from the last of them. */
    #pen: CanvasPoint;
    /** How many places stay when the pen moves on: all before the last two points of the pen. */
    #settled = 1;

    /** Start a stroke where the pen goes down, at a zoom. */
    constructor(ink: Ink, zoom: number, pen: InkSample) {
        // start the way with the pen's first point
        this.#distance = 1 / zoom;
        this.#size = ink.size;
        const first = { ...pen, pressure: pen.pressure ?? 0.5 };
        this.#way = [first];
        this.#pens = [first];
        this.#pen = pen;
    }

    /** Follow the pen to its next point. */
    move(pen: InkSample): void {
        // wait until the pen moves by a screen pixel
        this.#pen = pen;
        const from = present(this.#pens.at(-1), "a point of the pen");
        const length = Math.hypot(pen.x - from.x, pen.y - from.y);
        if (length < this.#distance) {
            return;
        }

        // press half without a stylus, and less the faster the pen is
        const pace = (length / this.#size) * (FRAME_TIME / Math.max(1, pen.time - from.time));
        const pressure = pen.pressure ?? (1 - Math.min(1, pace)) / 2;
        const to = { ...pen, pressure };

        // draw the line before again, as a curve towards the pen
        const start = this.#pens.at(-2);
        this.#way.length = this.#settled;
        if (start !== undefined) {
            this.#draw(this.#pens.at(-3), start, from, to);
        }
        this.#settled = this.#way.length;

        // draw the line to the pen
        this.#draw(start, from, to, undefined);
        this.#pens = [...this.#pens.slice(-2), to];
    }

    /** Read the stroke's points up to the pen, from a time on. */
    points(since = -Infinity): InkStrokePoint[] {
        // read a dot where the pen did not move
        const end = this.#way.length - 1;
        if (end === 0) {
            return [this.#pointAt(0)];
        }

        // smooth every third place, and end at the pen
        const points: InkStrokePoint[] = [];
        for (let i = 0; i < end - 1; i += POINT_DISTANCE) {
            if (this.#placeAt(i).time >= since) {
                points.push(this.#pointAt(i));
            }
        }
        const { x, y } = this.#pen;
        points.push({ ...this.#pointAt(end), x, y });

        return points;
    }

    /** Read the stroke's points as x, y and pressure triples, to a hundredth. */
    triples(): number[] {
        const values = this.points().flatMap(({ x, y, pressure }) => [x, y, pressure]);

        return values.map((value) => Math.round(value * 100) / 100);
    }

    /** Add the places of a curve between two points of the pen, bent by the points around. */
    #draw(
        before: CanvasPoint | undefined,
        from: InkStrokePoint,
        to: InkStrokePoint,
        after: CanvasPoint | undefined,
    ): void {
        // pull each end towards its neighbours
        const line = { x: to.x - from.x, y: to.y - from.y };
        const length = Math.hypot(line.x, line.y);
        const first = before === undefined ? undefined : pullAt(before, from, to, length);
        const last = after === undefined ? undefined : pullAt(from, to, after, length);

        // bend an end of the stroke as much as the other end of the curve
        const start = first ?? mirror(last ?? line, line);
        const end = last ?? mirror(first ?? line, line);

        // add a place for each screen pixel
        const count = Math.max(1, Math.round(length / this.#distance));
        for (let i = 1; i <= count; i++) {
            const share = i / count;
            this.#way.push({
                x: curve(from.x, start.x, end.x, to.x, share),
                y: curve(from.y, start.y, end.y, to.y, share),
                time: mix(from.time, to.time, share),
                pressure: to.pressure,
            });
        }
    }

    /** Read a place, past either end the one as far before it, turned around that end. */
    #placeAt(index: number): InkStrokePoint {
        // read a place of the way
        const last = this.#way.length - 1;
        const within = Math.min(last, Math.max(0, index));
        const end = present(this.#way[within], "a place of the stroke");
        if (within === index) {
            return end;
        }

        // turn the way around its end, so that it goes on straight
        const inside = Math.min(last, Math.max(0, 2 * within - index));
        const { x, y, time, pressure } = present(this.#way[inside], "a place of the stroke");

        return { x: 2 * end.x - x, y: 2 * end.y - y, time, pressure };
    }

    /** Smooth a place by those before and after it. */
    #pointAt(index: number): InkStrokePoint {
        // smooth it a little and a lot
        const near = this.#averageAt(index, WEIGHTS);
        const far = this.#averageAt(index, FAR_WEIGHTS);

        // smooth it a lot where that moves it by a step at most
        const away = Math.hypot(far.x - near.x, far.y - near.y) / (STEP * this.#distance);
        const share = 1 / (1 + away ** 4);

        return {
            x: mix(near.x, far.x, share),
            y: mix(near.y, far.y, share),
            time: this.#placeAt(index).time,
            pressure: this.#averageAt(index, PRESSURE_WEIGHTS).pressure,
        };
    }

    /** Average a place and each pair around it by their weights. */
    #averageAt(index: number, weights: readonly number[]): Omit<InkStrokePoint, "time"> {
        const sum = { x: 0, y: 0, pressure: 0 };
        for (const [away, weight] of weights.entries()) {
            const before = this.#placeAt(index - away);
            const after = this.#placeAt(index + away);
            sum.x += (weight * (before.x + after.x)) / 2;
            sum.y += (weight * (before.y + after.y)) / 2;
            sum.pressure += (weight * (before.pressure + after.pressure)) / 2;
        }

        return sum;
    }
}

/**
 * Weigh a place and each pair around it to smooth over some screen pixels.
 *
 * The weights are a Gaussian times 3 - (distance / width)², a kernel of the fourth order.
 * It smooths as a Gaussian does, but leaves the size of a small curve.
 */
function smoothing(width: number): number[] {
    return weightsOf(3 * width, (away) => {
        const square = (away / width) ** 2;

        return (3 - square) * Math.exp(-square / 2);
    });
}

/** Weigh a place and each pair around it by their distance, to 1 in all. */
function weightsOf(reach: number, weigh: (away: number) => number): number[] {
    const weights = Array.from(
        { length: reach + 1 },
        (_, away) => (away === 0 ? 1 : 2) * weigh(away),
    );
    const total = weights.reduce((sum, weight) => sum + weight, 0);

    return weights.map((weight) => weight / total);
}

/** Read the pull of a curve at a point between two others, as long as the curve's line. */
function pullAt(
    before: CanvasPoint,
    point: CanvasPoint,
    after: CanvasPoint,
    length: number,
): CanvasPoint {
    // weigh the direction to each neighbour by the distance to the other
    const inward = directionOf(before, point);
    const outward = directionOf(point, after);
    const weight = length / (inward.length + outward.length);

    return {
        x: weight * (inward.x * outward.length + outward.x * inward.length),
        y: weight * (inward.y * outward.length + outward.y * inward.length),
    };
}

/** Read the pull at the other end of an even curve along a line. */
function mirror(pull: CanvasPoint, line: CanvasPoint): CanvasPoint {
    return { x: 2 * line.x - pull.x, y: 2 * line.y - pull.y };
}

/** Read the distance between two points and the direction at unit length. */
function directionOf(from: CanvasPoint, to: CanvasPoint): CanvasPoint & { length: number } {
    const length = Math.hypot(to.x - from.x, to.y - from.y);

    return { x: (to.x - from.x) / length, y: (to.y - from.y) / length, length };
}

/** Read a value on a curve between two others, from the pull at each. */
function curve(from: number, start: number, end: number, to: number, share: number): number {
    // weigh the values and pulls by the cubic that meets both
    const rest = 1 - share;
    const line = from * rest * rest * (1 + 2 * share) + to * share * share * (3 - 2 * share);

    return line + share * rest * (start * rest - end * share);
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

/** Read the points of a flat end around a centre, ahead on the normal's side. */
function cutOf(centre: CanvasPoint, normal: CanvasPoint, radius: number): CanvasPoint[] {
    // lean the tip, each corner twice so that the outline stays sharp there
    const lean = radius * LEAN;
    const ahead = {
        x: centre.x + normal.x * radius - normal.y * lean,
        y: centre.y + normal.y * radius + normal.x * lean,
    };
    const behind = { x: 2 * centre.x - ahead.x, y: 2 * centre.y - ahead.y };

    return [ahead, ahead, behind, behind];
}

/** Write a coordinate to two decimals, enough below a pixel. */
function round(value: number): string {
    return String(Math.round(value * 100) / 100);
}
