/** The samples along a segment when finding where it enters or leaves a region. */
const SAMPLES = 400;

/** The bisection steps that refine each region edge, to about 1e-14 of the segment. */
const REFINEMENTS = 40;

/** The shortest piece a cut leaves, in grid units: shorter pieces read as specks at 16px. */
const MINIMUM = 1.5;

/** The shortest end a cut leaves past a corner, in grid units: shorter ends read as hooks. */
const TAIL = 2;

/** The widest solid a cut removes whole, in grid units: a point, never a body. */
const POINT = 4;

/** The stroke width of the gap around a shape apart: a 1.5 edge plus a 1.5 gap each side. */
const GAP_WIDTH = 4.5;

/** The side of the square a vendored mark fills: the 24 grid less 2 units of padding each side. */
const MARK_SIDE = 20;

/** The steps per unit a written number snaps to: 1e-6, above the 1e-15 noise of platform trig. */
const SNAP = 1e6;

/** The tokens of path data: commands and numbers, arc flags possibly glued to their neighbours. */
const TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gu;

/** A point on the 24 grid. */
export type Point = readonly [x: number, y: number];

/** An affine transform as SVG's six matrix values: x and y per x, per y, then the shift. */
export type Matrix = readonly [
    xx: number,
    yx: number,
    xy: number,
    yy: number,
    dx: number,
    dy: number,
];

/** The part of the grid a cut removes, as a test of each point. */
export type Region = (point: Point) => boolean;

/** One drawn piece of a subpath: a line, a cubic curve or an elliptical arc. */
export type Segment =
    | { readonly kind: "line"; readonly from: Point; readonly to: Point }
    | {
          readonly kind: "cubic";
          readonly from: Point;
          readonly first: Point;
          readonly second: Point;
          readonly to: Point;
      }
    | {
          readonly kind: "arc";
          readonly from: Point;
          readonly radii: Point;
          readonly rotation: number;
          readonly large: boolean;
          readonly sweep: boolean;
          readonly to: Point;
      };

/** What a filled version does with a shape: stroke it, fill it, fill it apart, or cut it out. */
export type FillRole = "stroke" | "body" | "apart" | "cut";

/** One shape of a figure: its path, how it is painted and what its filled version does with it. */
export interface Shape {
    /** The path data. */
    readonly path: Path;
    /** Whether the shape is filled in the current color instead of stroked. */
    readonly isSolid: boolean;
    /** Whether a solid shape fills by the even odd rule, leaving its inner rings open. */
    readonly hasHoles: boolean;
    /** What the filled version does with the shape. */
    readonly fill: FillRole;
    /** The x of the axis the shape turns back around in a mirrored icon, to stay upright. */
    readonly upright: number | undefined;
}

/** A run of connected segments from one move, open or closed. */
export interface Subpath {
    /** The segments in drawing order. */
    readonly segments: readonly Segment[];
    /** Whether the run closes back to its start. */
    readonly closed: boolean;
}

/** The center form of an arc: its center, radii, rotation, start angle and sweep. */
interface Ellipse {
    /** The center. */
    readonly center: Point;
    /** The radii, scaled up when the endpoints lie too far apart. */
    readonly radii: Point;
    /** The rotation in radians. */
    readonly phi: number;
    /** The start angle in radians. */
    readonly theta: number;
    /** The signed sweep in radians. */
    readonly delta: number;
}

/** A path's data on the 24 grid, parsed into exact lines, cubics and arcs. */
export class Path {
    /** The subpaths in drawing order. */
    readonly subpaths: readonly Subpath[];

    /** Create a path from its subpaths. */
    constructor(subpaths: readonly Subpath[]) {
        this.subpaths = subpaths;
    }

    /** Write a number in hundredths. */
    static format(value: number): string {
        // drop the noise of platform trig
        const snapped = Math.round(value * SNAP) / (SNAP / 100);

        return String(Math.round(snapped) / 100 + 0);
    }

    /** Parse SVG path data, absolute and relative, quadratics turned into cubics. */
    static parse(data: string): Path {
        // refuse characters that are neither tokens nor separators
        const stray = data.replace(TOKEN, "").replace(/[\s,]/gu, "");
        if (stray !== "") {
            throw new TypeError(`path data has stray characters '${stray}': '${data}'`);
        }

        // read tokens one at a time
        const tokens = data.match(TOKEN) ?? [];
        let index = 0;

        // read the next number, failing at the end
        const number = (): number => {
            // take the token and step past it
            const token = tokens[index];
            index += 1;
            if (token === undefined) {
                throw new TypeError(`path data ends early: '${data}'`);
            }

            return Number(token);
        };

        // read the next arc flag
        const flag = (): boolean => {
            // take the token without stepping past it yet
            const token = tokens[index] ?? "";

            // split a flag glued to the next number, like "01", "1-3" or "0.5", since a flag is one digit
            if (token.length > 1 && (token[0] === "0" || token[0] === "1")) {
                tokens[index] = token.slice(1);

                return token[0] === "1";
            }
            index += 1;

            return Number(token) === 1;
        };

        // walk the commands, tracking the pen, the subpath start, the last control point and command
        const subpaths: { segments: Segment[]; closed: boolean; start: Point }[] = [];
        let pen: Point = [0, 0];
        let start: Point = [0, 0];
        let control: Point | undefined;
        let command = "";
        let previous = "";
        const current = () => {
            const subpath = subpaths.at(-1);
            if (subpath === undefined) {
                throw new TypeError(`path data must start with a move: '${data}'`);
            }

            return subpath;
        };
        while (index < tokens.length) {
            // read a new command, else repeat the last one
            const token = tokens[index] ?? "";
            if (/[A-Za-z]/u.test(token)) {
                command = token;
                index += 1;
            }
            // refuse numbers after a close, which takes none
            else if (command === "Z" || command === "z") {
                throw new TypeError(`path data has numbers after a close: '${data}'`);
            }
            const upper = command.toUpperCase();
            const isRelative = command !== upper;
            const base: Point = isRelative ? pen : [0, 0];
            const at = (x: number, y: number): Point => [base[0] + x, base[1] + y];

            // move, then repeat as lines
            if (upper === "M") {
                pen = at(number(), number());
                start = pen;
                subpaths.push({ segments: [], closed: false, start });
                command = isRelative ? "l" : "L";
                control = undefined;
            }
            // close back to the start
            else if (upper === "Z") {
                if (pen[0] !== start[0] || pen[1] !== start[1]) {
                    current().segments.push({ kind: "line", from: pen, to: start });
                }
                current().closed = true;
                pen = start;
                control = undefined;
            }
            // straight lines
            else if (upper === "L" || upper === "H" || upper === "V") {
                const to: Point =
                    upper === "L"
                        ? at(number(), number())
                        : upper === "H"
                          ? [(isRelative ? pen[0] : 0) + number(), pen[1]]
                          : [pen[0], (isRelative ? pen[1] : 0) + number()];
                current().segments.push({ kind: "line", from: pen, to });
                pen = to;
                control = undefined;
            }
            // cubics, smooth cubics reflecting the last control point
            else if (upper === "C" || upper === "S") {
                const first: Point =
                    upper === "C"
                        ? at(number(), number())
                        : control === undefined || (previous !== "C" && previous !== "S")
                          ? pen
                          : [2 * pen[0] - control[0], 2 * pen[1] - control[1]];
                const second = at(number(), number());
                const to = at(number(), number());
                current().segments.push({ kind: "cubic", from: pen, first, second, to });
                pen = to;
                control = second;
            }
            // quadratics raised to cubics, smooth quadratics reflecting the last middle point
            else if (upper === "Q" || upper === "T") {
                const middle: Point =
                    upper === "Q"
                        ? at(number(), number())
                        : control === undefined || (previous !== "Q" && previous !== "T")
                          ? pen
                          : [2 * pen[0] - control[0], 2 * pen[1] - control[1]];
                const to = at(number(), number());
                const first: Point = [
                    pen[0] + (2 / 3) * (middle[0] - pen[0]),
                    pen[1] + (2 / 3) * (middle[1] - pen[1]),
                ];
                const second: Point = [
                    to[0] + (2 / 3) * (middle[0] - to[0]),
                    to[1] + (2 / 3) * (middle[1] - to[1]),
                ];
                current().segments.push({ kind: "cubic", from: pen, first, second, to });
                pen = to;
                control = middle;
            }
            // elliptical arcs
            else if (upper === "A") {
                const radii: Point = [number(), number()];
                const rotation = number();
                const large = flag();
                const sweep = flag();
                const to = at(number(), number());

                // draw an arc without radius as a line, as SVG does
                const isEmpty = to[0] === pen[0] && to[1] === pen[1];
                if (!isEmpty && (radii[0] === 0 || radii[1] === 0)) {
                    current().segments.push({ kind: "line", from: pen, to });
                }
                // draw any other arc, and omit one that ends where it starts
                else if (!isEmpty) {
                    current().segments.push({
                        kind: "arc",
                        from: pen,
                        radii,
                        rotation,
                        large,
                        sweep,
                        to,
                    });
                }
                pen = to;
                control = undefined;
            }
            // refuse anything else
            else {
                throw new TypeError(`path command '${command}' is not supported`);
            }
            previous = upper;
        }

        return new Path(subpaths.map(({ segments, closed }) => ({ segments, closed })));
    }

    /** Apply a transform to every segment, arcs only under similarity transforms. */
    transform(matrix: Matrix): Path {
        return new Path(
            this.subpaths.map(({ segments, closed }) => ({
                segments: segments.map((segment) => transformSegment(segment, matrix)),
                closed,
            })),
        );
    }

    /** Cut a region out, joining connected pieces and dropping specks and short islands. */
    cut(region: Region, island: number): Path {
        const subpaths: Subpath[] = [];
        for (const subpath of this.subpaths) {
            // split each segment into the pieces outside the region
            const runs: Segment[][] = [];
            let run: Segment[] = [];
            let isWhole = true;
            for (const segment of subpath.segments) {
                const intervals = kept(segment, region);
                if (intervals.length !== 1 || intervals[0]?.[0] !== 0 || intervals[0][1] !== 1) {
                    isWhole = false;
                }
                for (const [low, high] of intervals) {
                    if (high - low < 1e-6) {
                        continue;
                    }
                    if (low > 0 && run.length > 0) {
                        runs.push(run);
                        run = [];
                    }
                    run.push(piece(segment, low, high));
                    if (high < 1) {
                        runs.push(run);
                        run = [];
                    }
                }
            }
            if (run.length > 0) {
                runs.push(run);
            }

            // leave a subpath the region misses, else join the run that wraps around its start
            const first = subpath.segments[0];
            if (isWhole) {
                subpaths.push({ segments: runs[0] ?? [], closed: subpath.closed });
                continue;
            }
            if (subpath.closed && runs.length > 1 && first !== undefined && !region(first.from)) {
                const last = runs.pop() ?? [];
                runs[0] = [...last, ...(runs[0] ?? [])];
            }
            // drop specks, and cut pieces shorter than the island length
            for (const whole of runs) {
                const segments = trimmed(whole, subpath);
                const length = lengthOf(segments);
                if (length >= MINIMUM && length >= island) {
                    subpaths.push({ segments, closed: false });
                }
            }
        }

        return new Path(subpaths);
    }

    /** Whether the region touches any segment. */
    touches(region: Region): boolean {
        return this.subpaths.some(({ segments }) =>
            segments.some((segment) => {
                const intervals = kept(segment, region);

                return intervals.length !== 1 || intervals[0]?.[0] !== 0 || intervals[0][1] !== 1;
            }),
        );
    }

    /** Measure the widest extent of the path's bounds. */
    extent(): number {
        const [left, top, right, bottom] = this.bounds();

        return Math.max(right - left, bottom - top);
    }

    /** Find the center of the path's bounds. */
    center(): Point {
        const [left, top, right, bottom] = this.bounds();

        return [(left + right) / 2, (top + bottom) / 2];
    }

    /** Find the path's bounds, sampled at nine points along every segment. */
    bounds(): readonly [left: number, top: number, right: number, bottom: number] {
        // sample every segment
        const points = this.subpaths.flatMap(({ segments }) =>
            segments.flatMap((segment) =>
                Array.from({ length: 9 }, (_, step) => pointAt(segment, step / 8)),
            ),
        );
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);

        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }

    /** Write the path data, numbers rounded to hundredths. */
    toString(): string {
        return this.subpaths
            .map(({ segments, closed }) => {
                const head = segments[0];
                const move =
                    head === undefined
                        ? ""
                        : `M${Path.format(head.from[0])} ${Path.format(head.from[1])}`;

                return move + segments.map(emit).join("") + (closed ? "Z" : "");
            })
            .join("");
    }
}

/** An icon's shapes with their group transforms applied, ready to carve. */
export class Figure {
    /** The shapes in drawing order. */
    readonly shapes: readonly Shape[];

    /** Create a figure from its shapes. */
    constructor(shapes: readonly Shape[]) {
        this.shapes = shapes;
    }

    /** Read the paths of an icon source's body, each under the groups around it. */
    static read(body: string): Figure {
        // walk the elements, tracking the groups around each path
        const shapes: Shape[] = [];
        const stack: Matrix[] = [];
        for (const [, element, attributes = ""] of body.matchAll(/<(\/?g|path)\b([^>]*)>/gu)) {
            // enter and leave groups
            if (element === "g") {
                const transform = /transform="([^"]*)"/u.exec(attributes)?.[1];
                if (transform === undefined) {
                    throw new TypeError("icon group must have a transform");
                }
                stack.push(matrixOf(transform));
            } else if (element === "/g") {
                stack.pop();
            }
            // read a path under every group around it
            else {
                const data = / d="([^"]*)"/u.exec(attributes)?.[1];
                if (data === undefined) {
                    throw new TypeError("icon path must have data");
                }
                const path = stack
                    .toReversed()
                    .reduce((placed, matrix) => placed.transform(matrix), Path.parse(data));

                // move the shape's upright axis with it
                const axis = / data-upright="([^"]*)"/u.exec(attributes)?.[1];
                const upright =
                    axis === undefined
                        ? undefined
                        : stack
                              .toReversed()
                              .reduce<Point>(
                                  (point, matrix) => apply(matrix, point),
                                  [Number(axis), 12],
                              )[0];
                shapes.push({
                    path,
                    isSolid: / fill="/u.test(attributes),
                    hasHoles: attributes.includes("evenodd"),
                    fill: fillOf(attributes),
                    upright,
                });
            }
        }

        return new Figure(shapes);
    }

    /**
     * Cut a region out, removing the solid points it touches and refusing larger solids.
     *
     * Cut pieces shorter than the island length go too.
     */
    carve(region: Region, island: number): Figure {
        const shapes: Shape[] = [];
        for (const shape of this.shapes) {
            // leave the untouched subpaths of a solid
            if (shape.isSolid) {
                const subpaths = shape.path.subpaths.filter((subpath) => {
                    // leave a subpath the region misses, and refuse to remove more than a point
                    const alone = new Path([subpath]);
                    if (!alone.touches(region)) {
                        return true;
                    }
                    if (alone.extent() > POINT) {
                        throw new RangeError("solid part crosses the cut");
                    }

                    return false;
                });
                if (subpaths.length > 0) {
                    shapes.push({ ...shape, path: new Path(subpaths) });
                }
            }
            // cut a stroked path
            else {
                shapes.push({ ...shape, path: shape.path.cut(region, island) });
            }
        }

        return new Figure(shapes);
    }

    /** Drop the bodies a region covers, and shorten its strokes. */
    clear(region: Region, island: number): Figure {
        const shapes = this.shapes.flatMap((shape): Shape[] => {
            // drop each body whose four sides the region covers
            if (shape.fill === "body") {
                const subpaths = shape.path.subpaths.filter((subpath) => {
                    // find the middle of each side
                    const [left, top, right, bottom] = new Path([subpath]).bounds();
                    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
                    const sides: readonly Point[] = [
                        [x, top],
                        [right, y],
                        [x, bottom],
                        [left, y],
                    ];

                    return !sides.every(region);
                });

                return subpaths.length === 0 ? [] : [{ ...shape, path: new Path(subpaths) }];
            }
            // shorten a stroke
            else if (shape.fill === "stroke" && !shape.isSolid) {
                return [{ ...shape, path: shape.path.cut(region, island) }];
            }
            // leave the rest
            else {
                return [shape];
            }
        });

        return new Figure(shapes);
    }

    /** Draw the filled version with its cuts masked out, or none without a body. */
    filled(mask: string): string | undefined {
        // find the bodies and the shapes apart from them, else draw no filled version
        const bodies = this.shapes.filter((shape) => shape.fill === "body");
        const aparts = this.shapes.filter((shape) => shape.fill === "apart");
        if (bodies.length === 0 && aparts.length === 0) {
            return undefined;
        }

        // fill the bodies, their outline as their edge
        const filled = bodies
            .map((shape) => elementOf({ ...shape, isSolid: true, fill: "stroke" }, true))
            .join("");

        // mask the cuts and the gaps around the shapes apart out of the bodies, per upright axis
        const cuts = this.shapes.filter((shape) => shape.fill === "cut");
        const black = [
            ...cuts.map((shape) => [shape.upright, cutOf(shape)] as const),
            ...aparts.map((shape) => [shape.upright, gapOf(shape)] as const),
        ];
        const masked = [...Map.groupBy(black, ([upright]) => upright)].reduce(
            (base, [upright, covers], index) =>
                Figure.hide(
                    base,
                    index === 0 ? mask : `${mask}-${String(index)}`,
                    covers.map(([, cover]) => cover).join(""),
                    upright,
                ),
            filled,
        );

        // fill the shapes apart inside their gaps
        const apart = aparts
            .map((shape) => elementOf({ ...shape, isSolid: true, fill: "stroke" }, true))
            .join("");

        // draw the other shapes as they are
        const others = this.shapes.filter((shape) => shape.fill === "stroke");

        return masked + apart + others.map((shape) => elementOf(shape, false)).join("");
    }

    /** Read a vendored solid mark, such as a brand's, fitted and centered inside the padding. */
    static mark(source: string): string {
        // refuse any shape but paths, which every vendored mark draws with
        const elements = [
            ...source.matchAll(/<(path|circle|ellipse|rect|line|polyline|polygon|g)\b[^>]*>/gu),
        ];
        const other = elements.find(([, element]) => element !== "path");
        if (other !== undefined) {
            throw new TypeError(`vendored mark must draw only paths, not '${String(other[1])}'`);
        }

        // read the paths and the box around them all
        const isOdd = source.includes('fill-rule="evenodd"');
        const paths = elements.map(([element]) => {
            const data = / d="([^"]*)"/u.exec(element)?.[1];
            if (data === undefined) {
                throw new TypeError("vendored mark path must have data");
            }

            return Path.parse(data);
        });
        const boxes = paths.map((path) => path.bounds());
        const left = Math.min(...boxes.map((box) => box[0]));
        const top = Math.min(...boxes.map((box) => box[1]));
        const right = Math.max(...boxes.map((box) => box[2]));
        const bottom = Math.max(...boxes.map((box) => box[3]));

        // scale the longer side to the square's and center the mark on the grid
        const scale = MARK_SIDE / Math.max(right - left, bottom - top);
        const matrix: Matrix = [
            scale,
            0,
            0,
            scale,
            12 - ((left + right) / 2) * scale,
            12 - ((top + bottom) / 2) * scale,
        ];
        const rule = isOdd ? ' fill-rule="evenodd"' : "";

        return paths
            .map(
                (path) =>
                    `<path d="${path.transform(matrix).toString()}" fill="currentColor" stroke="none"${rule}/>`,
            )
            .join("");
    }

    /**
     * Draw a body without what black shapes cover, the shapes turned back around an upright axis.
     *
     * A mask does not see the styles around its use, so the group under the mask turns,
     * and the group inside turns the body back.
     */
    static hide(body: string, mask: string, black: string, upright?: number): string {
        // mask the body in place
        if (upright === undefined) {
            return `<mask id="${mask}" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path d="M0 0h24v24H0Z" fill="#fff" stroke="none"/>${black}</mask><g mask="url(#${mask})">${body}</g>`;
        }
        // mask the turned body, the mask wide enough for the grid turned around any axis
        else {
            const turn = `data-upright="${Path.format(upright)}"`;

            return `<mask id="${mask}" maskUnits="userSpaceOnUse" x="-24" y="0" width="72" height="24"><path d="M-24 0h72v24H-24Z" fill="#fff" stroke="none"/>${black}</mask><g ${turn} mask="url(#${mask})"><g ${turn}>${body}</g></g>`;
        }
    }

    /** Write the shapes as source elements, solids filled in the current color. */
    toString(): string {
        return this.shapes.map((shape) => elementOf(shape, false)).join("");
    }
}

/** Read what the filled version does with a shape, stroking it by default. */
function fillOf(attributes: string): FillRole {
    const fill = /data-fill="([^"]*)"/u.exec(attributes)?.[1] ?? "stroke";
    if (fill !== "stroke" && fill !== "body" && fill !== "apart" && fill !== "cut") {
        throw new TypeError(`icon shape has unknown fill '${fill}'`);
    }

    return fill;
}

/** Write a shape as a source element with its paint and fill role. */
function elementOf(shape: Shape, isEdged: boolean): string {
    // paint a solid in the current color, stroking its edge only when asked
    const edge = isEdged ? "" : ' stroke="none"';
    const solid = shape.isSolid
        ? ` fill="currentColor"${edge}${shape.hasHoles ? ' fill-rule="evenodd"' : ""}`
        : "";

    // name the fill role when it differs from the default
    const fill = shape.fill === "stroke" ? "" : ` data-fill="${shape.fill}"`;

    return `<path d="${shape.path.toString()}"${solid}${fill}${uprightOf(shape)}/>`;
}

/** Write a shape's gap in black for a mask, one stroke wide outside its filled edge. */
function gapOf(shape: Shape): string {
    return `<path d="${shape.path.toString()}" fill="#000" stroke="#000" stroke-width="${GAP_WIDTH}"/>`;
}

/** Write a shape's upright axis as its source attribute, or nothing without one. */
function uprightOf(shape: Shape): string {
    return shape.upright === undefined ? "" : ` data-upright="${Path.format(shape.upright)}"`;
}

/** Write a shape in black for a mask, so the mask hides it. */
function cutOf(shape: Shape): string {
    const paint = shape.isSolid ? ' fill="#000" stroke="none"' : ' stroke="#000"';

    return `<path d="${shape.path.toString()}"${paint}/>`;
}

/** The regions a cut removes: around a point, or along a line. */
export const Region = {
    /** The disc of a radius around a point. */
    around(center: Point, radius: number): Region {
        return (point) => Math.hypot(point[0] - center[0], point[1] - center[1]) < radius;
    },

    /** The band of a half width along a line between two points. */
    along(from: Point, to: Point, distance: number): Region {
        const length = Math.hypot(to[0] - from[0], to[1] - from[1]);

        return (point) => {
            // find the nearest point of the line, then its distance
            const share =
                ((point[0] - from[0]) * (to[0] - from[0]) +
                    (point[1] - from[1]) * (to[1] - from[1])) /
                (length * length);
            const clamped = Math.max(0, Math.min(1, share));
            const nearest: Point = [
                from[0] + (to[0] - from[0]) * clamped,
                from[1] + (to[1] - from[1]) * clamped,
            ];

            return Math.hypot(point[0] - nearest[0], point[1] - nearest[1]) < distance;
        };
    },
};

/** Read an SVG transform list as one matrix: matrix, translate, scale and rotate. */
export function matrixOf(text: string): Matrix {
    let result: Matrix = [1, 0, 0, 1, 0, 0];
    for (const [, name, list = ""] of text.matchAll(/(\w+)\(([^)]*)\)/gu)) {
        // read the arguments
        const values = list
            .trim()
            .split(/[\s,]+/u)
            .map(Number);
        const [first = 0, second, third] = values;

        // build each transform's matrix
        let matrix: Matrix;
        if (name === "matrix") {
            const [xx = 1, yx = 0, xy = 0, yy = 1, dx = 0, dy = 0] = values;
            matrix = [xx, yx, xy, yy, dx, dy];
        } else if (name === "translate") {
            matrix = [1, 0, 0, 1, first, second ?? 0];
        } else if (name === "scale") {
            matrix = [first, 0, 0, second ?? first, 0, 0];
        } else if (name === "rotate") {
            const angle = (first * Math.PI) / 180;
            const [cx, cy] = [second ?? 0, third ?? 0];
            const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
            matrix = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
        } else {
            throw new TypeError(`transform '${String(name)}' is not supported`);
        }
        result = compose(result, matrix);
    }

    return result;
}

/** Compose two matrices, the second applied first. */
function compose(outer: Matrix, inner: Matrix): Matrix {
    const [xx1, yx1, xy1, yy1, dx1, dy1] = outer;
    const [xx2, yx2, xy2, yy2, dx2, dy2] = inner;

    return [
        xx1 * xx2 + xy1 * yx2,
        yx1 * xx2 + yy1 * yx2,
        xx1 * xy2 + xy1 * yy2,
        yx1 * xy2 + yy1 * yy2,
        xx1 * dx2 + xy1 * dy2 + dx1,
        yx1 * dx2 + yy1 * dy2 + dy1,
    ];
}

/** Apply a matrix to a point. */
function apply(matrix: Matrix, point: Point): Point {
    const [xx, yx, xy, yy, dx, dy] = matrix;

    return [xx * point[0] + xy * point[1] + dx, yx * point[0] + yy * point[1] + dy];
}

/** Transform a segment, an arc by its rotation, uniform scale and mirroring. */
function transformSegment(segment: Segment, matrix: Matrix): Segment {
    // move the points of lines and cubics
    if (segment.kind === "line") {
        return { kind: "line", from: apply(matrix, segment.from), to: apply(matrix, segment.to) };
    }
    if (segment.kind === "cubic") {
        return {
            kind: "cubic",
            from: apply(matrix, segment.from),
            first: apply(matrix, segment.first),
            second: apply(matrix, segment.second),
            to: apply(matrix, segment.to),
        };
    }

    // scale, turn and possibly mirror an arc
    const [xx, yx, xy, yy] = matrix;
    const scale = Math.hypot(xx, yx);
    const rotation = segment.rotation + (Math.atan2(yx, xx) * 180) / Math.PI;

    return {
        kind: "arc",
        from: apply(matrix, segment.from),
        radii: [segment.radii[0] * scale, segment.radii[1] * scale],
        rotation,
        large: segment.large,
        sweep: xx * yy - yx * xy > 0 ? segment.sweep : !segment.sweep,
        to: apply(matrix, segment.to),
    };
}

/** Convert an endpoint arc to its center form, as in SVG 1.1 appendix F.6.5. */
function ellipseOf(segment: Extract<Segment, { kind: "arc" }>): Ellipse {
    // move to the arc's own frame
    const [x1, y1] = segment.from;
    const [x2, y2] = segment.to;
    const phi = (segment.rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
    const [dx, dy] = [(x1 - x2) / 2, (y1 - y2) / 2];
    const [xp, yp] = [cos * dx + sin * dy, -sin * dx + cos * dy];

    // grow radii too small for the endpoints
    let [rx, ry] = [Math.abs(segment.radii[0]), Math.abs(segment.radii[1])];
    const scale = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
    if (scale > 1) {
        rx *= Math.sqrt(scale);
        ry *= Math.sqrt(scale);
    }

    // find the center on the side the flags pick
    const numerator = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
    const denominator = rx * rx * yp * yp + ry * ry * xp * xp;
    const magnitude = Math.sqrt(Math.max(0, numerator / denominator));
    const factor = segment.large === segment.sweep ? -magnitude : magnitude;
    const [cxp, cyp] = [(factor * rx * yp) / ry, (-factor * ry * xp) / rx];
    const center: Point = [
        cos * cxp - sin * cyp + (x1 + x2) / 2,
        sin * cxp + cos * cyp + (y1 + y2) / 2,
    ];

    // find the start angle and the sweep
    const theta = angleBetween(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
    let delta = angleBetween((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!segment.sweep && delta > 0) {
        delta -= 2 * Math.PI;
    } else if (segment.sweep && delta < 0) {
        delta += 2 * Math.PI;
    }

    return { center, radii: [rx, ry], phi, theta, delta };
}

/** Find the point a share of the way along a segment. */
function pointAt(segment: Segment, share: number): Point {
    // interpolate a line
    if (segment.kind === "line") {
        return [
            segment.from[0] + (segment.to[0] - segment.from[0]) * share,
            segment.from[1] + (segment.to[1] - segment.from[1]) * share,
        ];
    }

    // evaluate a cubic's Bernstein form
    if (segment.kind === "cubic") {
        const rest = 1 - share;
        const [w0, w1, w2, w3] = [
            rest ** 3,
            3 * rest * rest * share,
            3 * rest * share * share,
            share ** 3,
        ];
        const { from, first, second, to } = segment;

        return [
            w0 * from[0] + w1 * first[0] + w2 * second[0] + w3 * to[0],
            w0 * from[1] + w1 * first[1] + w2 * second[1] + w3 * to[1],
        ];
    }

    // walk an arc's angle
    const { center, radii, phi, theta, delta } = ellipseOf(segment);
    const angle = theta + delta * share;
    const [x, y] = [radii[0] * Math.cos(angle), radii[1] * Math.sin(angle)];

    return [
        center[0] + Math.cos(phi) * x - Math.sin(phi) * y,
        center[1] + Math.sin(phi) * x + Math.cos(phi) * y,
    ];
}

/** Cut the piece of a segment between two shares of its way. */
function piece(segment: Segment, low: number, high: number): Segment {
    // find the piece's ends
    const from = pointAt(segment, low);
    const to = pointAt(segment, high);

    // leave a line's ends
    if (segment.kind === "line") {
        return { kind: "line", from, to };
    }

    // split a cubic twice with de Casteljau's construction
    if (segment.kind === "cubic") {
        const right = split([segment.from, segment.first, segment.second, segment.to], low)[1];
        const [start, first, second, end] =
            high < 1 ? split(right, (high - low) / (1 - low))[0] : right;

        return { kind: "cubic", from: start, first, second, to: end };
    }

    // leave an arc's ellipse, its large flag following the new span
    const { delta } = ellipseOf(segment);

    return { ...segment, from, to, large: Math.abs(delta * (high - low)) > Math.PI };
}

/** Split a cubic's control points at a share of its way. */
function split(
    points: readonly [Point, Point, Point, Point],
    share: number,
): [[Point, Point, Point, Point], [Point, Point, Point, Point]] {
    // mix the control points level by level down to the split point
    const mix = (from: Point, to: Point): Point => [
        from[0] + (to[0] - from[0]) * share,
        from[1] + (to[1] - from[1]) * share,
    ];
    const [p0, p1, p2, p3] = points;
    const [a0, a1, a2] = [mix(p0, p1), mix(p1, p2), mix(p2, p3)];
    const [b0, b1] = [mix(a0, a1), mix(a1, a2)];
    const middle = mix(b0, b1);

    return [
        [p0, a0, b0, middle],
        [middle, b1, a2, p3],
    ];
}

/** Find the share intervals of a segment that lie outside a region. */
function kept(segment: Segment, region: Region): readonly (readonly [low: number, high: number])[] {
    // sample whether each step lies outside
    const outside = Array.from(
        { length: SAMPLES + 1 },
        (_, step) => !region(pointAt(segment, step / SAMPLES)),
    );
    const intervals: [number, number][] = [];
    let begin = outside[0] === true ? 0 : undefined;

    // refine each change of side by bisection
    for (let step = 1; step <= SAMPLES; step++) {
        const was = outside[step - 1];
        const is = outside[step];
        if (is === was) {
            continue;
        }
        let low = (step - 1) / SAMPLES;
        let high = step / SAMPLES;
        for (let refinement = 0; refinement < REFINEMENTS; refinement++) {
            const middle = (low + high) / 2;
            if (!region(pointAt(segment, middle)) === was) {
                low = middle;
            } else {
                high = middle;
            }
        }
        const edge = (low + high) / 2;
        if (is === true) {
            begin = edge;
        } else if (begin !== undefined) {
            intervals.push([begin, edge]);
            begin = undefined;
        }
    }
    if (begin !== undefined) {
        intervals.push([begin, 1]);
    }

    return intervals;
}

/** Drop the short ends a cut leaves past a corner, but never an open subpath's own ends. */
function trimmed(run: readonly Segment[], subpath: Subpath): Segment[] {
    // copy the run to shorten
    const segments = [...run];
    const { closed } = subpath;

    // drop a hook at the start
    const [first, second] = segments;
    const start = subpath.segments[0];
    if (first !== undefined && second !== undefined && start !== undefined) {
        const isCut = closed || distanceOf(first.from, start.from) > 1e-6;
        if (isCut && lengthOf([first]) < TAIL && isCorner(first, second)) {
            segments.shift();
        }
    }

    // drop a hook at the end
    const [before, last] = [segments.at(-2), segments.at(-1)];
    const end = subpath.segments.at(-1);
    if (before !== undefined && last !== undefined && end !== undefined) {
        const isCut = closed || distanceOf(last.to, end.to) > 1e-6;
        if (isCut && lengthOf([last]) < TAIL && isCorner(before, last)) {
            segments.pop();
        }
    }

    return segments;
}

/** Whether two connected segments turn by more than 30 degrees where they meet. */
function isCorner(before: Segment, after: Segment): boolean {
    const [ahead, corner, behind] = [pointAt(before, 0.98), before.to, pointAt(after, 0.02)];
    const turn = angleBetween(
        corner[0] - ahead[0],
        corner[1] - ahead[1],
        behind[0] - corner[0],
        behind[1] - corner[1],
    );

    return Math.abs(turn) > Math.PI / 6;
}

/** Measure the distance between two points. */
function distanceOf(from: Point, to: Point): number {
    return Math.hypot(to[0] - from[0], to[1] - from[1]);
}

/** Measure a run's length along 16 steps of each segment. */
function lengthOf(segments: readonly Segment[]): number {
    let total = 0;
    for (const segment of segments) {
        const points = Array.from({ length: 17 }, (_, step) => pointAt(segment, step / 16));
        for (let step = 0; step < 16; step++) {
            const [from, to] = [points[step], points[step + 1]];
            if (from !== undefined && to !== undefined) {
                total += Math.hypot(to[0] - from[0], to[1] - from[1]);
            }
        }
    }

    return total;
}

/** Write one segment's command after its start. */
function emit(segment: Segment): string {
    if (segment.kind === "line") {
        return `L${Path.format(segment.to[0])} ${Path.format(segment.to[1])}`;
    }
    if (segment.kind === "cubic") {
        const points = [segment.first, segment.second, segment.to];

        return `C${points.map(([x, y]) => `${Path.format(x)} ${Path.format(y)}`).join(" ")}`;
    }
    const rotation = ((segment.rotation % 360) + 360) % 360;

    return `A${Path.format(segment.radii[0])} ${Path.format(segment.radii[1])} ${Path.format(rotation)} ${segment.large ? 1 : 0} ${segment.sweep ? 1 : 0} ${Path.format(segment.to[0])} ${Path.format(segment.to[1])}`;
}

/** Measure the signed angle from one vector to another. */
function angleBetween(ux: number, uy: number, vx: number, vy: number): number {
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
}
