import { expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { Ink, InkStroke } from "./ink.ts";
import type { CanvasPoint } from "./shape.ts";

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
    // press hard on the left half and lightly on the right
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

/** What a hand draws: where it is along the way. */
type Hand = (length: number) => CanvasPoint;

/** Draw some screen pixels of a hand at a speed, read in whole pixels at a rate in Hz. */
function drawn(hand: Hand, length: number, speed: number, rate: number, tremor = 0): InkStroke[] {
    // read where the pen is at each event, trembling nine times a second
    const reads = Array.from({ length: Math.ceil((length / speed) * rate) + 1 }, (_, index) => {
        const time = Math.min((length / speed) * 1000, (index * 1000) / rate);
        const { x, y } = hand((time / 1000) * speed);
        const angle = 2 * Math.PI * 9 * (time / 1000);

        return {
            x: Math.round(x + tremor * Math.sin(angle)),
            y: Math.round(y + tremor * Math.cos(angle)),
            time,
            pressure: null,
        };
    });

    // read the stroke after each event
    const [first = { x: 0, y: 0, time: 0, pressure: null }] = reads;

    return reads.map((_, count) => {
        const stroke = new InkStroke(PEN, 1, first);
        reads.slice(1, count + 1).forEach((read) => stroke.move(read));

        return stroke;
    });
}

/** Loop 120 px across, 377 px around. */
const loop: Hand = (length) => ({
    x: 0.2 * length + 60 * Math.sin(length / 60),
    y: 60 * (1 - Math.cos(length / 60)),
});

/** Write an e 10 px high: a bar, then round it. */
const letter: Hand = (length) =>
    length < 10
        ? { x: length, y: 5 }
        : { x: 5 + 5 * Math.cos((length - 10) / 5), y: 5 - 5 * Math.sin((length - 10) / 5) };

/** Draw a straight line. */
const straight: Hand = (length) => ({ x: length, y: 0 });

/** Draw a square corner after 60 px. */
const corner: Hand = (length) => ({ x: Math.min(60, length), y: Math.max(0, length - 60) });

/** Count how often a line bends the other way, past a hundredth of a turn. */
function bends(points: readonly CanvasPoint[]): number {
    const angles = points.slice(1).map((point, index) => {
        const before = present(points[index], "the point before");

        return Math.atan2(point.y - before.y, point.x - before.x);
    });
    const turns = angles.slice(1).flatMap((angle, index) => {
        const turn = angle - present(angles[index], "the angle before");
        const around = Math.atan2(Math.sin(turn), Math.cos(turn));

        return Math.abs(around) > (2 * Math.PI) / 100 ? [Math.sign(around)] : [];
    });

    return turns.slice(1).filter((turn, index) => turn !== turns[index]).length;
}

/** Measure how far the points are from what the hand drew at most. */
function strayed(points: readonly CanvasPoint[], hand: Hand, length: number): number {
    const way = Array.from({ length: length * 4 + 1 }, (_, index) => hand(index / 4));

    return Math.max(
        ...points.map(({ x, y }) => Math.min(...way.map((at) => Math.hypot(at.x - x, at.y - y)))),
    );
}

/** The devices and speeds a hand draws with: events a second and screen pixels a second. */
const DEVICES = [60, 125, 1000].flatMap((rate) =>
    [150, 400, 900].map((speed) => ({ rate, speed })),
);

test.for(DEVICES)("draw a smooth loop at $rate Hz and $speed px a second", ({ rate, speed }) => {
    const points = present(drawn(loop, 700, speed, rate).at(-1), "the stroke").points();

    // bend one way, on the drawn line
    expect({ bends: bends(points), isOn: strayed(points, loop, 700) < 1 }).toEqual({
        bends: 0,
        isOn: true,
    });
});

test("end at the pen after each event", () => {
    // follow a mouse of 125 Hz
    const strokes = drawn(loop, 700, 400, 125);
    const ends = strokes.map((stroke) => present(stroke.points().at(-1), "the end"));

    // read the place of the event
    const pens = ends.map((_, index) => loop(Math.min(700, (index * 400) / 125)));
    expect(ends.map(({ x, y }) => [x, y])).toEqual(
        pens.map(({ x, y }) => [Math.round(x), Math.round(y)]),
    );
});

test("draw behind the pen what the stroke becomes", () => {
    // compare the stroke at each event with the one at the end
    const strokes = drawn(loop, 700, 400, 125).map((stroke) => stroke.points());
    const last = present(strokes.at(-1), "the stroke");
    const moves = strokes.flatMap((points) =>
        points.slice(0, -1).map(({ x, y }, index) => {
            const later = present(last[index], "the point at the end");

            return Math.hypot(later.x - x, later.y - y);
        }),
    );

    // move no point by a pixel
    expect(Math.max(...moves)).toBeLessThan(1);
});

test("smooth a tremor", () => {
    // tremble by a pixel on a line at 150 px a second
    const points = present(drawn(straight, 400, 150, 1000, 1).at(-1), "the stroke").points();

    // stay within a pixel of the line, away from its ends
    expect(Math.max(...points.slice(5, -5).map(({ y }) => Math.abs(y)))).toBeLessThan(1);
});

test("leave a small letter open and a corner sharp", () => {
    // read the farthest places of the e, and how near the line comes to the corner
    const small = present(drawn(letter, 38, 120, 125).at(-1), "the letter").points();
    const square = present(drawn(corner, 120, 300, 125).at(-1), "the corner").points();
    const heights = small.map(({ y }) => y);
    const near = Math.min(...square.map(({ x, y }) => Math.hypot(60 - x, y)));

    expect({
        height: Math.round(Math.max(...heights) - Math.min(...heights)),
        near: Math.round(near * 10) / 10,
    }).toEqual({ height: 9, near: 1.5 });
});

test("thin a fast stroke softly", () => {
    // draw slowly, then fast
    const stroke = new InkStroke(PEN, 1, { x: 0, y: 0, time: 0, pressure: null });
    for (let x = 1; x <= 100; x++) {
        stroke.move({ x, y: 0, time: x * 20, pressure: null });
    }
    for (let x = 110; x <= 400; x += 10) {
        stroke.move({ x, y: 0, time: 2000 + (x - 100), pressure: null });
    }

    // press less by a tenth at most from one point to the next, 0 up to a rounding
    const pressures = stroke.points().map(({ pressure }) => pressure);
    const steps = pressures.slice(1).map((pressure, index) => (pressures[index] ?? 0) - pressure);
    expect({
        start: Math.round((pressures[10] ?? 0) * 100) / 100,
        end: Math.round((pressures.at(-1) ?? 0) * 100) / 100,
        isSoft: steps.every((step) => step > -1e-9 && step < 0.1),
    }).toEqual({ start: 0.4, end: 0, isSoft: true });
});

test("draw a dot where the pen rests", () => {
    // tremble by less than a pixel for five seconds
    const stroke = new InkStroke(PEN, 1, { x: 0, y: 0, time: 0, pressure: 0.5 });
    stroke.move({ x: 0.4, y: 0.2, time: 1000, pressure: 0.5 });
    stroke.move({ x: 0.1, y: 0.3, time: 5000, pressure: 0.5 });

    expect(stroke.triples()).toEqual([0, 0, 0.5]);
});

test("draw a highlighter evenly wide under any pressure", () => {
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

    // expect 8 line widths of 4 at the ends and on either half, 16 to each side
    expect([width(5), width(60), width(140), width(185)]).toEqual([16, 16, 16, 16]);
});

test("cut both ends of a highlight at one slant", () => {
    // read the corners around the ends of a line 32 pixels wide
    const outline = new Ink(4, "highlighter").outline([0, 0, 0.5, 50, 0, 0.5, 100, 0, 0.5]);
    const left = outline.toSorted((one, other) => one.x - other.x)[0];
    const right = outline.toSorted((one, other) => other.x - one.x)[0];

    expect([left, right]).toEqual([
        { x: -4.8, y: 16 },
        { x: 104.8, y: -16 },
    ]);
});
