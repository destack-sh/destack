import type { CanvasBox, CanvasOutline, CanvasPoint } from "./shape.ts";

/** The bumps around a cloud's outline. */
const CLOUD_BUMPS = 10;

/** The points of a star, as drawing tools start with. */
const STAR_POINTS = 5;

/** The share of a star's radius its inner corners have, as a pentagram's. */
const STAR_DEPTH = 0.382;

/** The corners of each outline with straight sides, as shares of its box, in order around it. */
const CORNERS: Readonly<Partial<Record<CanvasOutline, readonly CanvasPoint[]>>> = {
    diamond: [
        { x: 0.5, y: 0 },
        { x: 1, y: 0.5 },
        { x: 0.5, y: 1 },
        { x: 0, y: 0.5 },
    ],
    triangle: [
        { x: 0.5, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
    ],
    hexagon: [
        { x: 0.25, y: 0 },
        { x: 0.75, y: 0 },
        { x: 1, y: 0.5 },
        { x: 0.75, y: 1 },
        { x: 0.25, y: 1 },
        { x: 0, y: 0.5 },
    ],
    pentagon: Array.from({ length: 5 }, (_, index) => {
        const angle = (index * 2 * Math.PI) / 5 - Math.PI / 2;

        return { x: 0.5 + Math.cos(angle) * 0.5, y: 0.5 + Math.sin(angle) * 0.5 };
    }),
    star: Array.from({ length: STAR_POINTS * 2 }, (_, index) => {
        const angle = (index * Math.PI) / STAR_POINTS - Math.PI / 2;
        const radius = index % 2 === 0 ? 0.5 : 0.5 * STAR_DEPTH;

        return { x: 0.5 + Math.cos(angle) * radius, y: 0.5 + Math.sin(angle) * radius };
    }),
};

/** The outline of a box: the path it draws, and where a line from its middle leaves it. */
export const Outline = {
    /** Read the path of an outline in the box's own pixels, its corners rounded. */
    path(outline: CanvasOutline, box: CanvasBox, radius: number): string {
        // join the corners of straight sides
        const { width, height } = box;
        const corners = CORNERS[outline];
        if (corners !== undefined) {
            return roundPath(
                corners.map(({ x, y }) => ({ x: x * width, y: y * height })),
                radius,
            );
        }

        // draw a rounded rectangle, an ellipse or a cloud of bumps
        const [across, down] = [width / 2, height / 2];
        if (outline === "rectangle") {
            const round = Math.max(0, Math.min(radius, across, down));
            const turn = `a ${String(round)} ${String(round)} 0 0 1`;
            const [run, fall] = [width - round * 2, height - round * 2];
            const [back, up] = [`-${String(round)}`, `-${String(round)}`];

            return `M ${String(round)} 0 h ${String(run)} ${turn} ${String(round)} ${String(round)} v ${String(fall)} ${turn} ${back} ${String(round)} h -${String(run)} ${turn} ${back} ${up} v -${String(fall)} ${turn} ${String(round)} ${up} Z`;
        } else if (outline === "ellipse") {
            const arc = `A ${String(across)} ${String(down)} 0 1 0`;

            return `M 0 ${String(down)} ${arc} ${String(width)} ${String(down)} ${arc} 0 ${String(down)} Z`;
        } else {
            return cloudPath(width, height);
        }
    },

    /** Measure how far a line from a box's middle runs in a direction to its outline. */
    extent(box: CanvasBox, direction: CanvasPoint, outline: CanvasOutline): number {
        // meet the nearest of the straight sides
        const [across, down] = [box.width / 2, box.height / 2];
        const corners = CORNERS[outline]?.map(({ x, y }) => ({
            x: x * box.width - across,
            y: y * box.height - down,
        }));
        if (corners !== undefined) {
            return Math.min(
                ...corners.map((from, index) =>
                    cross(direction, from, corners[(index + 1) % corners.length] ?? from),
                ),
            );
        }

        // meet a rectangle's nearest side, or an ellipse, on which a cloud's bumps sit
        const [x, y] = [Math.abs(direction.x), Math.abs(direction.y)];

        return outline === "rectangle"
            ? Math.min(x === 0 ? Infinity : across / x, y === 0 ? Infinity : down / y)
            : 1 / Math.hypot(x / across, y / down);
    },
};

/** Measure how far a line from the origin runs to a side, infinite where it misses. */
function cross(direction: CanvasPoint, from: CanvasPoint, to: CanvasPoint): number {
    // solve the line and the side for where they meet, by the cross products of their directions
    const side = { x: to.x - from.x, y: to.y - from.y };
    const turn = direction.x * side.y - direction.y * side.x;
    const along = (from.x * side.y - from.y * side.x) / turn;
    const share = (from.x * direction.y - from.y * direction.x) / turn;

    return turn !== 0 && along > 0 && share >= 0 && share <= 1 ? along : Infinity;
}

/** Read the path of straight sides, each corner rounded as far as half its shorter side. */
function roundPath(corners: readonly CanvasPoint[], radius: number): string {
    const turns = corners.map((corner, index) => {
        // cut the corner on both of its sides
        const before = corners[(index + corners.length - 1) % corners.length] ?? corner;
        const after = corners[(index + 1) % corners.length] ?? corner;
        const least = Math.min(distance(corner, before), distance(corner, after)) / 2;
        const cut = Math.min(radius, least);
        const point = `${String(corner.x)} ${String(corner.y)}`;
        if (cut <= 0) {
            return point;
        }

        // bend around it
        const [start, end] = [pointToward(corner, before, cut), pointToward(corner, after, cut)];

        return `${String(start.x)} ${String(start.y)} Q ${point} ${String(end.x)} ${String(end.y)}`;
    });

    return `M ${turns.join(" L ")} Z`;
}

/** Measure the distance between two points. */
function distance(from: CanvasPoint, to: CanvasPoint): number {
    return Math.hypot(to.x - from.x, to.y - from.y);
}

/** Find the point some way from one point to another. */
function pointToward(from: CanvasPoint, to: CanvasPoint, way: number): CanvasPoint {
    const share = way / distance(from, to);

    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
}

/** Read the path of a cloud: bumps around an ellipse inside the box. */
function cloudPath(width: number, height: number): string {
    // place the bumps around an ellipse
    const rx = width / 2;
    const ry = height / 2;
    const corners = Array.from({ length: CLOUD_BUMPS }, (_, index) => {
        const angle = (index / CLOUD_BUMPS) * Math.PI * 2;

        return { x: rx + Math.cos(angle) * rx * 0.82, y: ry + Math.sin(angle) * ry * 0.78 };
    });
    const bumps = corners.map((from, index) => {
        // bulge each bump outward between two corners
        const to = corners[(index + 1) % CLOUD_BUMPS] ?? from;
        const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        const out = { x: middle.x - rx, y: middle.y - ry };
        const length = Math.hypot(out.x, out.y) || 1;
        const bulge = Math.hypot(to.x - from.x, to.y - from.y) * 0.45;
        const pull = {
            x: middle.x + (out.x / length) * bulge,
            y: middle.y + (out.y / length) * bulge,
        };

        return `Q ${String(pull.x)} ${String(pull.y)} ${String(to.x)} ${String(to.y)}`;
    });
    const first = corners[0] ?? { x: 0, y: ry };

    return `M ${String(first.x)} ${String(first.y)} ${bumps.join(" ")} Z`;
}
