import { expect, test } from "@destack/test";
import { Ink } from "./ink.ts";

test("outline a straight mouse stroke within the pen's width, round at both ends", () => {
    // a 100 px line of mouse points, which report one pressure throughout
    const points: number[] = [];
    for (let x = 0; x <= 100; x += 5) {
        points.push(x, 0, 0.5);
    }
    const outline = new Ink(4, "ink").outline(points);
    const ys = outline.map((point) => point.y);
    const xs = outline.map((point) => point.x);

    // stay within half the pen size either side, and reach past both ends by the caps
    expect(Math.max(...ys)).toBeLessThanOrEqual(4.0001);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(-4.0001);
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(70);
    expect(Ink.path(outline).startsWith("M ")).toBe(true);
});

test("draw a dot for one point, and nothing for none", () => {
    expect(new Ink(4, "ink").outline([10, 10, 0.5]).length).toBe(15);
    expect(new Ink(4, "ink").outline([])).toEqual([]);
});

test("thin a stylus stroke where it presses lighter", () => {
    // press hard on the left half and lightly on the right, away from the tapers
    const points: number[] = [];
    for (let x = 0; x <= 200; x += 5) {
        points.push(x, 0, x < 100 ? 1 : 0.1);
    }
    const outline = new Ink(4, "ink").outline(points);
    const width = (at: number) =>
        Math.max(
            ...outline
                .filter((point) => Math.abs(point.x - at) < 3)
                .map((point) => Math.abs(point.y)),
        );
    expect(width(60)).toBeGreaterThan(width(140));
});

test("simplify a straight run to its ends, and keep a corner", () => {
    // a straight 100 px line of 21 points, and an L of two 50 px legs
    const line: number[] = [];
    for (let x = 0; x <= 100; x += 5) {
        line.push(x, 0, 0.5);
    }
    const corner: number[] = [];
    for (let step = 0; step <= 10; step += 1) {
        corner.push(step * 5, 0, 0.5);
    }
    for (let step = 1; step <= 10; step += 1) {
        corner.push(50, step * 5, 0.4);
    }

    // keep each end of the line, and the corner between the legs with its pressure
    expect({
        line: Ink.simplify(line, 0.5),
        corner: Ink.simplify(corner, 0.5),
    }).toEqual({
        line: [0, 0, 0.5, 100, 0, 0.5],
        corner: [0, 0, 0.5, 50, 0, 0.5, 50, 50, 0.4],
    });
});

test("draw a highlighter evenly wide, whatever the pressure, with round ends untapered", () => {
    // press hard on the left half and lightly on the right
    const points: number[] = [];
    for (let x = 0; x <= 200; x += 5) {
        points.push(x, 0, x < 100 ? 1 : 0.1);
    }
    const outline = new Ink(4, "highlighter").outline(points);
    const width = (at: number) =>
        Math.max(
            ...outline
                .filter((point) => Math.abs(point.x - at) < 3)
                .map((point) => Math.round(Math.abs(point.y))),
        );

    // keep half of 8 line widths of 4 near the ends, where the pen lags, and on either half
    expect([width(5), width(60), width(140), width(185)]).toEqual([16, 16, 16, 16]);
});
