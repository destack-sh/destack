import type { CanvasLine } from "./state.ts";
import type { CanvasForm, CanvasHead, CanvasPoint } from "./shape.ts";

/** The canvas pixels of an arrow's head along its line. */
const HEAD = 12;

/** The heads drawn as filled shapes, the others as lines. */
const FILLED_HEADS: ReadonlySet<CanvasHead> = new Set(["triangle", "dot"]);

/** A head at one end of an arrow. */
export interface ArrowHead {
    /** Its path. */
    readonly path: string;
    /** Whether it is filled. */
    readonly isFilled: boolean;
}

/** The heads an arrow draws at its ends. */
export type ArrowEnds = Pick<
    Extract<CanvasForm, { readonly kind: "arrow" }>,
    "kind" | "startHead" | "endHead"
>;

/** The paths an arrow draws: its line, and a head at each end. */
export const ArrowPath = {
    /** Run a line through an elbow's corners, else one curve through the middle. */
    line(line: CanvasLine): string {
        const { start, end, corners } = line;
        if (corners.length > 0) {
            return `M ${[start, ...corners, end].map(pathPoint).join(" L ")}`;
        }

        return `M ${pathPoint(start)} Q ${pathPoint(pullOf(line))} ${pathPoint(end)}`;
    },

    /** List the heads of an arrow's ends, each aimed along the line that arrives there. */
    heads(form: CanvasForm | ArrowEnds, line: CanvasLine): readonly ArrowHead[] {
        // aim by the curve's pull, or by an elbow's nearest corners
        if (form.kind !== "arrow") {
            return [];
        }
        const pull = pullOf(line);
        const ends = [
            { head: form.startHead, at: line.start, from: line.corners[0] ?? pull },
            { head: form.endHead, at: line.end, from: line.corners.at(-1) ?? pull },
        ];

        return ends.flatMap(({ head, at, from }) =>
            head === "none"
                ? []
                : [{ path: headPath(head, at, from), isFilled: FILLED_HEADS.has(head) }],
        );
    },
};

/** Find the point that pulls a curve through its middle. */
function pullOf({ start, middle, end }: CanvasLine): CanvasPoint {
    return {
        x: 2 * middle.x - (start.x + end.x) / 2,
        y: 2 * middle.y - (start.y + end.y) / 2,
    };
}

/** Read the path of a head at an arrow's end, pointing away from the curve's pull. */
function headPath(head: Exclude<CanvasHead, "none">, at: CanvasPoint, pull: CanvasPoint): string {
    // aim the head along the curve's pull
    const length = Math.hypot(at.x - pull.x, at.y - pull.y) || 1;
    const along = { x: (at.x - pull.x) / length, y: (at.y - pull.y) / length };
    const across = { x: -along.y, y: along.x };
    const back = (distance: number, side: number) =>
        `${String(at.x - along.x * distance + across.x * side)} ${String(at.y - along.y * distance + across.y * side)}`;
    const tip = `${String(at.x)} ${String(at.y)}`;

    // open chevron, closed triangle, dot or bar
    if (head === "arrow") {
        return `M ${back(HEAD, HEAD / 2)} L ${tip} L ${back(HEAD, -HEAD / 2)}`;
    } else if (head === "triangle") {
        return `M ${back(HEAD, HEAD / 2)} L ${tip} L ${back(HEAD, -HEAD / 2)} Z`;
    } else if (head === "dot") {
        const radius = HEAD / 3;

        return `M ${String(at.x - radius)} ${String(at.y)} a ${String(radius)} ${String(radius)} 0 1 0 ${String(radius * 2)} 0 a ${String(radius)} ${String(radius)} 0 1 0 ${String(-radius * 2)} 0`;
    } else {
        return `M ${back(0, HEAD / 2)} L ${back(0, -HEAD / 2)}`;
    }
}

/** Write a point as a path does. */
function pathPoint({ x, y }: CanvasPoint): string {
    return `${String(x)} ${String(y)}`;
}
