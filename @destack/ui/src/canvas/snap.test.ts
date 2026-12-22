import { expect, test } from "@destack/test";
import { Snap } from "./snap.ts";

/** Two boxes in a row, 40 pixels apart. */
const ROW = [
    { x: 0, y: 0, width: 100, height: 50 },
    { x: 140, y: 0, width: 100, height: 50 },
];

test("snap to a gap equal to the one beside it, showing both", () => {
    // stand 3 pixels off the same gap after the second box
    const snapped = Snap.toBoxes({ x: 283, y: 13, width: 60, height: 20 }, ROW, 8, 0.5);

    expect(snapped).toEqual({
        by: { x: -3, y: 2 },
        guides: [
            { axis: "y", at: 25, from: 0, to: 340 },
            { axis: "y", at: 25, from: 100, to: 140 },
            { axis: "y", at: 25, from: 240, to: 280 },
        ],
    });
});

test("snap to the middle between two boxes", () => {
    // stand 2 pixels off the middle of a wide gap, on a row without a line nearby
    const row = [ROW[0], { x: 200, y: 0, width: 100, height: 50 }].flatMap((box) => box ?? []);
    const snapped = Snap.toBoxes({ x: 142, y: 12, width: 20, height: 5 }, row, 8, 0.5);

    expect(snapped.by).toEqual({ x: -2, y: 0 });
});

test("snap to the grid", () => {
    const snapped = Snap.toGrid({ x: 50, y: 35, width: 10, height: 10 }, 24);

    expect(snapped).toEqual({ by: { x: -2, y: -11 }, guides: [] });
});
