import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { Ink, InkStroke } from "./ink.ts";
import type { CanvasPoint } from "./state.ts";

/** A pen of lines two pixels wide. */
const PEN = new Ink(2, "ink");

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

test("round a stroke where it turns back", () => {
    // draw down 40 px and up again beside it, two pixels to either side
    const line = [0, 20, 40, 20, 0].map((y, index) => ({ x: Math.max(0, index - 2) * 3, y }));
    const outline = Ink.ribbon(line, [2, 2, 2, 2, 2]);

    // reach past the turn by the same two pixels
    expect(Math.max(...outline.map((point) => point.y))).toBeCloseTo(42, 5);
});

test("end a stroke once where the pen rests", () => {
    // draw a line, then rest until the smoothed point is at the pen
    const stroke = new InkStroke(PEN, 1, { x: 0, y: 0, elapsed: 0, pressure: 0.5 });
    stroke.move({ x: 6, y: 0, elapsed: 16, pressure: 0.5 });
    stroke.move({ x: 6, y: 0, elapsed: 5000, pressure: 0.5 });

    expect(stroke.points()).toEqual([0, 0, 0.5, 6, 0, 0.5]);
});

/** Draw what a hand moves through in some milliseconds, read at a rate in Hz. */
function drawn(rate: number, duration: number, at: (time: number) => CanvasPoint): InkStroke {
    const elapsed = 1000 / rate;
    const stroke = new InkStroke(PEN, 1, { ...at(0), elapsed: 0, pressure: null });
    for (let time = elapsed; time <= duration + 0.001; time += elapsed) {
        stroke.move({ ...at(time), elapsed, pressure: null });
    }

    return stroke;
}

/** Read how wide a stroke's outline is at each of its points. */
function widths(points: readonly number[], isDrawing: boolean): number[] {
    // measure from one side to the other, which the outline lists after the end's cap of 7 points
    const outline = PEN.outline(points, isDrawing);
    const count = points.length / 3;

    return Array.from({ length: count }, (_, index) => {
        const left = present(outline[index], "the left side");
        const right = present(outline[2 * count + 6 - index], "the right side");

        return Math.hypot(left.x - right.x, left.y - right.y);
    });
}

/** Loop 120 px across in 0.7 s. */
function loop(time: number): CanvasPoint {
    return { x: 0.2 * time + 60 * Math.sin(0.009 * time), y: 60 * (1 - Math.cos(0.009 * time)) };
}

/** Go 20 px a second, trembling by a pixel ten times a second. */
function tremble(time: number): CanvasPoint {
    return { x: 0.02 * time, y: Math.sin((2 * Math.PI * 10 * time) / 1000) };
}

test("draw one loop alike at every rate", () => {
    // draw the loop at three rates
    const strokes = [60, 240, 1000].map((rate) => drawn(rate, 700, loop).points());

    // reach the pen, and stay within 0.1 px of 2.8 px past the first 100 px
    const end = loop(700);
    const read = strokes.map((points) => ({
        end: points.slice(-3, -1),
        isEven: widths(points, true)
            .slice(points.length / 3 / 3)
            .every((width) => Math.abs(width - 2.8) < 0.1),
        isShort: points.length / 3 < 100,
    }));
    const expected = {
        end: [Math.round(end.x * 100) / 100, Math.round(end.y * 100) / 100],
        isEven: true,
        isShort: true,
    };

    expect(read).toEqual([expected, expected, expected]);
});

test("taper the end once the pen is up", () => {
    // draw 200 px in half a second
    const points = drawn(240, 500, (time) => ({ x: 0.4 * time, y: 0 })).points();
    const live = widths(points, true);
    const stored = widths(points, false);

    // change the last 8 px alone, down to 15 % of the width
    const isChanged = live.map((width, index) => width !== stored[index]);
    const near = points.filter((_, index) => index % 3 === 0).map((x) => x > 192);
    expect({ isChanged, end: (stored.at(-1) ?? 0) / (live.at(-1) ?? 0) }).toEqual({
        isChanged: near,
        end: 0.15,
    });
});

test("smooth a tremor of a slow hand", () => {
    // draw for two seconds
    const points = drawn(240, 2000, tremble).points().slice(0, -3);
    const heights = points.filter((_, index) => index % 3 === 1).map((y) => Math.abs(y));

    // stay within 0.6 px of the straight line
    expect(Math.max(...heights)).toBeLessThan(0.6);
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
