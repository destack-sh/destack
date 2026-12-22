import type { CanvasPoint } from "./state.ts";

/** The numbers a point of a path takes: its place, then its curve handles before and after it. */
const NODE_SIZE = 6;

/** The steps a curve is measured in, about 8 pixels apart on a segment of 200. */
const CURVE_STEPS = 24;

/** The precision of a search along a segment: a tenth of a pixel on one 1,000 pixels long. */
const SHARE_STEP = 0.0001;

/** The handle of a path's point: its place, or the pull of the curve before or after it. */
export type PathHandle = "place" | "before" | "after";

/** A point of a path, with the pulls of the curves on both sides, zero at a corner. */
export interface PathNode {
    /** Where it lies. */
    readonly place: CanvasPoint;
    /** The pull of the curve that arrives, from the place. */
    readonly before: CanvasPoint;
    /** The pull of the curve that leaves, from the place. */
    readonly after: CanvasPoint;
}

/** A place on a path nearest to a point: the segment, how far along it, and how far away. */
export interface PathHit {
    /** The segment, by the index of the point it leaves. */
    readonly segment: number;
    /** The share of the segment before it. */
    readonly share: number;
    /** The distance from the point. */
    readonly distance: number;
}

/** A line through points, straight or curved between each two, open or closed. */
export class CanvasPath {
    /** The points in order. */
    readonly nodes: readonly PathNode[];
    /** Whether the last point joins the first. */
    readonly isClosed: boolean;

    /** Make a path of points. */
    constructor(nodes: readonly PathNode[], isClosed: boolean) {
        this.nodes = nodes;
        this.isClosed = isClosed;
    }

    /** Read a path from the numbers a shape stores. */
    static of(numbers: readonly number[], isClosed: boolean): CanvasPath {
        // take the numbers of each point in turn
        const at = (index: number): CanvasPoint => ({
            x: numbers[index] ?? 0,
            y: numbers[index + 1] ?? 0,
        });
        const count = Math.floor(numbers.length / NODE_SIZE);
        const nodes = Array.from({ length: count }, (_, node) => ({
            place: at(node * NODE_SIZE),
            before: at(node * NODE_SIZE + 2),
            after: at(node * NODE_SIZE + 4),
        }));

        return new CanvasPath(nodes, isClosed);
    }

    /** Make a corner at a place. */
    static corner(place: CanvasPoint): PathNode {
        return { place, before: { x: 0, y: 0 }, after: { x: 0, y: 0 } };
    }

    /** Make a smooth point at a place, the curve through it pulled one way and the other. */
    static smooth(place: CanvasPoint, after: CanvasPoint): PathNode {
        return { place, before: { x: 0 - after.x, y: 0 - after.y }, after };
    }

    /** Write the numbers a shape stores, to hundredths of a pixel. */
    numbers(): number[] {
        return this.nodes
            .flatMap(({ place, before, after }) => [
                place.x,
                place.y,
                before.x,
                before.y,
                after.x,
                after.y,
            ])
            .map((value) => Math.round(value * 100) / 100);
    }

    /** List the segments: each point with the one it runs to. */
    segments(): readonly (readonly [PathNode, PathNode])[] {
        return this.nodes.flatMap((node, index) => {
            const isLast = index === this.nodes.length - 1;
            const next = this.nodes[isLast ? 0 : index + 1];

            return next === undefined || (isLast && !this.isClosed) ? [] : [[node, next] as const];
        });
    }

    /** Write the path as SVG draws it, from an origin. */
    svg(origin: CanvasPoint): string {
        // start at the first point
        const [first] = this.nodes;
        if (first === undefined) {
            return "";
        }
        const write = (place: CanvasPoint, by: CanvasPoint = { x: 0, y: 0 }): string =>
            `${String(origin.x + place.x + by.x)} ${String(origin.y + place.y + by.y)}`;

        // run a line between corners, else a curve by both pulls
        const parts = this.segments().map(([from, to]) =>
            isFlat(from.after) && isFlat(to.before)
                ? `L ${write(to.place)}`
                : `C ${write(from.place, from.after)} ${write(to.place, to.before)} ${write(to.place)}`,
        );

        return [`M ${write(first.place)}`, ...parts, ...(this.isClosed ? ["Z"] : [])].join(" ");
    }

    /** List points along the path, close enough to measure it by. */
    points(): readonly CanvasPoint[] {
        const [first] = this.nodes;
        const along = this.segments().flatMap(([from, to]) => {
            const steps = isFlat(from.after) && isFlat(to.before) ? 1 : CURVE_STEPS;

            return Array.from({ length: steps }, (_, step) =>
                pointAt(from, to, (step + 1) / steps),
            );
        });

        return first === undefined ? [] : [first.place, ...along];
    }

    /** Change one point. */
    with(index: number, node: PathNode): CanvasPath {
        return new CanvasPath(this.nodes.with(index, node), this.isClosed);
    }

    /** Add a point at the end. */
    add(node: PathNode): CanvasPath {
        return new CanvasPath([...this.nodes, node], this.isClosed);
    }

    /** Join the last point to the first. */
    close(): CanvasPath {
        return new CanvasPath(this.nodes, true);
    }

    /** Take a point out. */
    without(index: number): CanvasPath {
        return new CanvasPath(this.nodes.toSpliced(index, 1), this.isClosed);
    }

    /** Move a point or one of its pulls, the other pull staying in line unless broken. */
    drag(index: number, handle: PathHandle, to: CanvasPoint, isBroken: boolean): CanvasPath {
        // leave a path without the point alone
        const node = this.nodes[index];
        if (node === undefined) {
            return this;
        }

        // move the point with its pulls
        if (handle === "place") {
            return this.with(index, { ...node, place: to });
        }

        // turn the pull across to stay in line, keeping its length
        const pull = { x: to.x - node.place.x, y: to.y - node.place.y };
        const other = handle === "after" ? node.before : node.after;
        const length = Math.hypot(pull.x, pull.y) || 1;
        const share = Math.hypot(other.x, other.y) / length;
        const across = isBroken ? other : { x: 0 - pull.x * share, y: 0 - pull.y * share };

        return this.with(
            index,
            handle === "after"
                ? { ...node, after: pull, before: across }
                : { ...node, before: pull, after: across },
        );
    }

    /** Turn a smooth point into a corner, or a corner into a smooth point along its neighbours. */
    toggle(index: number): CanvasPath {
        // leave a path without the point alone
        const node = this.nodes[index];
        if (node === undefined) {
            return this;
        }

        // straighten a smooth point
        if (!isFlat(node.before) || !isFlat(node.after)) {
            return this.with(index, CanvasPath.corner(node.place));
        }

        // pull a third of the way along the line between the neighbours, as smooth curves do
        const count = this.nodes.length;
        const previous = this.nodes[index === 0 && this.isClosed ? count - 1 : index - 1] ?? node;
        const next = this.nodes[index === count - 1 && this.isClosed ? 0 : index + 1] ?? node;
        const after = {
            x: (next.place.x - previous.place.x) / 6,
            y: (next.place.y - previous.place.y) / 6,
        };

        return this.with(index, CanvasPath.smooth(node.place, after));
    }

    /** Add a point on a segment without changing the line, by splitting its curve there. */
    split({ segment, share }: PathHit): CanvasPath {
        // leave a path without the segment alone
        const [from, to] = this.segments()[segment] ?? [];
        if (from === undefined || to === undefined) {
            return this;
        }

        // halve the pulls toward the place, as de Casteljau splits a curve
        const start = from.place;
        const end = to.place;
        const leaving = shift(start, from.after);
        const arriving = shift(end, to.before);
        const one = between(start, leaving, share);
        const middle = between(leaving, arriving, share);
        const three = between(arriving, end, share);
        const left = between(one, middle, share);
        const right = between(middle, three, share);
        const place = between(left, right, share);
        const isStraight = isFlat(from.after) && isFlat(to.before);
        const added = isStraight
            ? CanvasPath.corner(place)
            : { place, before: difference(place, left), after: difference(place, right) };

        // shorten the pulls on both sides of it
        const nodes = [...this.nodes];
        const last = (segment + 1) % this.nodes.length;
        nodes[segment] = isStraight ? from : { ...from, after: difference(start, one) };
        nodes[last] = {
            ...(nodes[last] ?? to),
            before: isStraight ? to.before : difference(end, three),
        };

        return new CanvasPath(nodes.toSpliced(segment + 1, 0, added), this.isClosed);
    }

    /** Find the place on the path nearest to a point. */
    nearest(point: CanvasPoint): PathHit | undefined {
        let best: PathHit | undefined;
        for (const [segment, [from, to]] of this.segments().entries()) {
            // measure from the point to places along the segment
            const measure = (share: number): PathHit => {
                const at = pointAt(from, to, share);

                return { segment, share, distance: Math.hypot(at.x - point.x, at.y - point.y) };
            };
            let nearest = measure(0);
            for (let step = 1; step <= CURVE_STEPS; step += 1) {
                const hit = measure(step / CURVE_STEPS);
                nearest = hit.distance < nearest.distance ? hit : nearest;
            }

            // search on both sides of the nearest place, in halves of the step
            for (let way = 0.5 / CURVE_STEPS; way > SHARE_STEP; way /= 2) {
                const { share } = nearest;
                const [before, after] = [
                    measure(Math.max(0, share - way)),
                    measure(Math.min(1, share + way)),
                ];
                const closer = before.distance < after.distance ? before : after;
                nearest = closer.distance < nearest.distance ? closer : nearest;
            }
            best = best === undefined || nearest.distance < best.distance ? nearest : best;
        }

        return best;
    }

    /** Stretch the path from the origin by a factor on each axis. */
    scale(factor: CanvasPoint): CanvasPath {
        const stretch = (at: CanvasPoint) => ({ x: at.x * factor.x, y: at.y * factor.y });
        const nodes = this.nodes.map(({ place, before, after }) => ({
            place: stretch(place),
            before: stretch(before),
            after: stretch(after),
        }));

        return new CanvasPath(nodes, this.isClosed);
    }
}

/** Report whether a pull is none, as at a corner. */
function isFlat(pull: CanvasPoint): boolean {
    return pull.x === 0 && pull.y === 0;
}

/** Shift a point by a distance. */
function shift(point: CanvasPoint, by: CanvasPoint): CanvasPoint {
    return { x: point.x + by.x, y: point.y + by.y };
}

/** Read the distance from one point to another. */
function difference(from: CanvasPoint, to: CanvasPoint): CanvasPoint {
    return { x: to.x - from.x, y: to.y - from.y };
}

/** Find the place a share of the way from one point to another. */
function between(from: CanvasPoint, to: CanvasPoint, share: number): CanvasPoint {
    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
}

/** Find the place a share of the way along a segment. */
function pointAt(from: PathNode, to: PathNode, share: number): CanvasPoint {
    // weigh both ends and both pulls, as a cubic curve does
    const rest = 1 - share;
    const leaving = shift(from.place, from.after);
    const arriving = shift(to.place, to.before);
    const weigh = (axis: "x" | "y"): number =>
        rest ** 3 * from.place[axis] +
        3 * rest ** 2 * share * leaving[axis] +
        3 * rest * share ** 2 * arriving[axis] +
        share ** 3 * to.place[axis];

    return { x: weigh("x"), y: weigh("y") };
}
