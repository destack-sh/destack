import { expect, test } from "@destack/test";
import { CanvasPath } from "./path.ts";

/** A corner at the origin, a smooth point pulled to the right, and a corner below it. */
const ARCH = new CanvasPath(
    [
        CanvasPath.corner({ x: 0, y: 0 }),
        CanvasPath.smooth({ x: 100, y: 0 }, { x: 30, y: 0 }),
        CanvasPath.corner({ x: 100, y: 100 }),
    ],
    false,
);

test("write a path as numbers and read it back", () => {
    const read = CanvasPath.of(ARCH.numbers(), false);

    expect([ARCH.numbers(), read]).toEqual([
        [0, 0, 0, 0, 0, 0, 100, 0, -30, 0, 30, 0, 100, 100, 0, 0, 0, 0],
        ARCH,
    ]);
});

test("draw lines between corners and curves elsewhere, closed to the start", () => {
    const triangle = new CanvasPath(
        [
            CanvasPath.corner({ x: 0, y: 0 }),
            CanvasPath.corner({ x: 10, y: 0 }),
            CanvasPath.corner({ x: 0, y: 10 }),
        ],
        true,
    );

    expect([ARCH.svg({ x: 5, y: 5 }), triangle.svg({ x: 0, y: 0 })]).toEqual([
        "M 5 5 C 5 5 75 5 105 5 C 135 5 105 105 105 105",
        "M 0 0 L 10 0 L 0 10 L 0 0 Z",
    ]);
});

test("pull a curve on both sides of a point, or on one once broken", () => {
    // pull the second point's leaving side down, in line and then broken
    const inLine = ARCH.drag(1, "after", { x: 100, y: 60 }, false).nodes[1];
    const broken = ARCH.drag(1, "after", { x: 100, y: 60 }, true).nodes[1];

    expect([inLine, broken]).toEqual([
        { place: { x: 100, y: 0 }, before: { x: 0, y: -30 }, after: { x: 0, y: 60 } },
        { place: { x: 100, y: 0 }, before: { x: -30, y: 0 }, after: { x: 0, y: 60 } },
    ]);
});

test("split a curve without changing it", () => {
    // split at the place nearest to a point, then measure both along their lines
    const hit = ARCH.nearest({ x: 130, y: 40 });
    const split = hit === undefined ? ARCH : ARCH.split(hit);
    const strays = split.points().map((point) => ARCH.nearest(point)?.distance ?? Infinity);

    expect({ segment: hit?.segment, count: split.nodes.length }).toEqual({ segment: 1, count: 4 });
    expect(Math.max(...strays)).toBeLessThan(2);
});

test("turn a point into a corner and back into a curve along its neighbours", () => {
    const corner = ARCH.toggle(1);
    const curve = corner.toggle(1);

    expect([corner.nodes[1], curve.nodes[1]]).toEqual([
        { place: { x: 100, y: 0 }, before: { x: 0, y: 0 }, after: { x: 0, y: 0 } },
        {
            place: { x: 100, y: 0 },
            before: { x: -100 / 6, y: -100 / 6 },
            after: { x: 100 / 6, y: 100 / 6 },
        },
    ]);
});
