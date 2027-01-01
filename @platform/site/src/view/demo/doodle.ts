/** A point of a line, in canvas pixels. */
type Point = readonly [x: number, y: number];

/** The lines of a doodle, each as x, y and pressure in turn. */
export type Doodle = readonly (readonly number[])[];

/** The points between two corners of a curve, enough for a smooth line at twice the size. */
const STEPS = 8;

/** The points of a full turn. */
const TURN = 48;

/** The pixels a hand strays from the line. */
const WAVER = 1.2;

/** The corners of a star with five points, drawn in one line. */
const STAR_CORNERS = [0, 2, 4, 1, 3, 0] as const;

/** Draw a line by hand: a slow waver, and less pressure at both ends. */
function line(points: readonly Point[]): readonly number[] {
    return points.flatMap(([x, y], index) => {
        // press softer at both ends
        const share = index / Math.max(1, points.length - 1);
        const pressure = 0.35 + 0.3 * Math.sin(Math.PI * share);

        return [
            x + WAVER * Math.sin(index / 5 + y / 30),
            y + WAVER * Math.cos(index / 6 + x / 30),
            pressure,
        ];
    });
}

/** Draw a smooth curve through corners. */
function curve(corners: readonly Point[]): readonly number[] {
    const points = corners.slice(1).flatMap((to, index) => {
        // read the corners around this stretch
        const from = corners[index] ?? to;
        const before = corners[index - 1] ?? from;
        const after = corners[index + 2] ?? to;

        // bend from one corner to the next
        return Array.from({ length: STEPS }, (_, step): Point => {
            const share = step / (STEPS - 1);
            const along = (axis: 0 | 1) =>
                0.5 *
                (2 * from[axis] +
                    (to[axis] - before[axis]) * share +
                    (2 * before[axis] - 5 * from[axis] + 4 * to[axis] - after[axis]) * share ** 2 +
                    (3 * from[axis] - before[axis] - 3 * to[axis] + after[axis]) * share ** 3);

            return [along(0), along(1)];
        });
    });

    return line(points);
}

/** Draw an arc of an ellipse, turned around its middle. */
function arc(
    [x, y]: Point,
    [width, height]: Point,
    [from, to]: Point,
    tilt = 0,
): readonly number[] {
    return line(
        Array.from({ length: TURN + 1 }, (_, index): Point => {
            // find the point before the turn
            const angle = from + ((to - from) * index) / TURN;
            const across = width * Math.cos(angle);
            const down = height * Math.sin(angle);

            return [
                x + across * Math.cos(tilt) - down * Math.sin(tilt),
                y + across * Math.sin(tilt) + down * Math.cos(tilt),
            ];
        }),
    );
}

/** The things drawn by hand on a canvas. */
export const doodles = {
    /** Draw a globe, with a ring at a tilt unless it is null. */
    planet(radius: number, tilt: number | null): Doodle {
        // draw the globe a little past its start
        const middle: Point = [0, 0];
        const globe = arc(middle, [radius, radius], [-1.9, 4.6]);
        if (tilt === null) {
            return [globe];
        }

        // end the ring where the globe hides it
        const width = radius * 1.65;
        const height = radius * 0.42;
        const overlap = Math.acos(
            Math.sqrt((radius ** 2 - height ** 2) / (width ** 2 - height ** 2)),
        );
        const ring = arc(middle, [width, height], [-overlap, Math.PI + overlap], tilt);

        return [globe, ring];
    },

    /** Shade the lower right of a globe with short lines. */
    shade(radius: number): Doodle {
        return [0.35, 0.55, 0.75, 0.95].map((share) => {
            const start = 1.35 - share;
            const end = 0.2 + share;

            return line([
                [radius * 0.92 * Math.cos(start), radius * 0.92 * Math.sin(start)],
                [radius * 0.92 * Math.cos(end), radius * 0.92 * Math.sin(end)],
            ]);
        });
    },

    /** Draw a star in one line. */
    star(radius: number): Doodle {
        return [
            curve(
                STAR_CORNERS.flatMap((corner): readonly Point[] => {
                    const angle = (corner * 2 * Math.PI) / 5 - Math.PI / 2;
                    const point: Point = [radius * Math.cos(angle), radius * Math.sin(angle)];

                    return [point, point];
                }),
            ),
        ];
    },

    /** Draw a moon with three craters. */
    moon(radius: number): Doodle {
        return [
            arc([0, 0], [radius, radius], [-1.2, 5.3]),
            arc([-radius * 0.35, -radius * 0.35], [radius * 0.24, radius * 0.18], [0, 6.1]),
            arc([radius * 0.38, radius * 0.12], [radius * 0.22, radius * 0.18], [1, 7]),
            arc([-radius * 0.22, radius * 0.5], [radius * 0.14, radius * 0.1], [0, 6]),
        ];
    },

    /** Draw a rocket on the way up. */
    rocket(): Doodle {
        return [
            // body
            curve([
                [-16, 40],
                [-24, 4],
                [-15, -32],
                [0, -56],
                [15, -32],
                [24, 4],
                [16, 40],
                [-16, 40],
            ]),
            // window
            arc([0, -8], [9, 9], [-1, 5.5]),
            // fins
            curve([
                [-22, 12],
                [-40, 36],
                [-38, 54],
                [-17, 38],
            ]),
            curve([
                [22, 12],
                [40, 36],
                [38, 54],
                [17, 38],
            ]),
            // flame
            curve([
                [-10, 46],
                [-8, 64],
                [0, 84],
                [8, 64],
                [10, 46],
            ]),
        ];
    },
};
