import { expect, test } from "@destack/test";
import { Figure, Path, Region } from "./path.ts";

test("parse every command and write it absolute", () => {
    // lines, a close, a relative move, cubics, a smooth cubic, quadratics, a smooth quadratic, an arc
    const path = Path.parse("M2 3h4v2l1 1H2V3zm8 7c1 1 2 2 3 3s2 0 3 1q1 1 2 0t2 0a2 2 0 0 1 2 2Z");
    expect(path.toString()).toBe(
        "M2 3L6 3L6 5L7 6L2 6L2 3ZM10 10C11 11 12 12 13 13C14 14 15 13 16 14C16.67 14.67 17.33 14.67 18 14C18.67 13.33 19.33 13.33 20 14A2 2 0 0 1 22 16L10 10Z",
    );
});

test("write a hundredth the same under one ulp of noise either side", () => {
    // 5.145 is the issues mark's radius, on the rounding boundary
    const values = [
        5.145,
        5.145 + Number.EPSILON * 8,
        5.145 - Number.EPSILON * 8,
        -0.001,
        0.004999999999,
    ];
    expect(values.map((value) => Path.format(value))).toEqual([
        "5.15",
        "5.15",
        "5.15",
        "0",
        "0.01",
    ]);
});

test("split arc flags glued to the numbers after them", () => {
    // read "00.5" as two flags and .5, "014" as two flags and 4, and "11-3" as two flags and -3
    expect(Path.parse("M0 0a1 1 0 00.5 0a1 1 0 014 0a1 1 0 11-3 0").toString()).toBe(
        "M0 0A1 1 0 0 0 0.5 0A1 1 0 0 1 4.5 0A1 1 0 1 1 1.5 0",
    );
});

test("omit an arc that ends where it starts and draw a flat arc as a line", () => {
    // an arc back to its own start draws nothing, and an arc with a zero radius is a straight line
    expect(Path.parse("M2 2a3 3 0 0 1 0 0l2 0a0 3 0 0 1 2 2").toString()).toBe("M2 2L4 2L6 4");
});

test("refuse stray characters and numbers after a close", () => {
    // a stray letter and a close followed by bare numbers both fail instead of looping
    expect(() => Path.parse("M2 3h4ZX 1 1")).toThrow(
        "path data has stray characters 'X': 'M2 3h4ZX 1 1'",
    );
    expect(() => Path.parse("M2 3h4Z 1 1")).toThrow(
        "path data has numbers after a close: 'M2 3h4Z 1 1'",
    );
});

test("cut a region out of a line", () => {
    // keep the pieces on both sides of a disc
    expect(
        Path.parse("M2 12h20")
            .cut(Region.around([12, 12], 2), 0)
            .toString(),
    ).toBe("M2 12L10 12M14 12L22 12");
});

test("drop a short cut piece and keep a short uncut line", () => {
    // drop the 1 unit right of the disc, keep the short line the disc misses
    expect(
        Path.parse("M2 12h13M2 4h1")
            .cut(Region.around([12, 12], 2), 0)
            .toString(),
    ).toBe("M2 12L10 12M2 4L3 4");
});

test("drop the short end a cut leaves past a corner", () => {
    // end the line at its corner instead of the 1 unit left above the disc
    expect(
        Path.parse("M2 9H12V20")
            .cut(Region.around([12, 12], 2), 0)
            .toString(),
    ).toBe("M2 9L12 9M12 14L12 20");

    // keep an open path's own short end
    expect(
        Path.parse("M2 4H12V5M20 4V20")
            .cut(Region.around([20, 12], 2), 0)
            .toString(),
    ).toBe("M2 4L12 4L12 5M20 4L20 10M20 14L20 20");
});

test("read a path under its group's transform", () => {
    // turn a horizontal line upright
    expect(Figure.read('<g transform="rotate(90 12 12)"><path d="M4 12h16"/></g>').toString()).toBe(
        '<path d="M12 4L12 20"/>',
    );
});

test("carve away a solid point and refuse a larger solid", () => {
    // remove the dot the region touches, keeping the solid it misses
    const dotted = Figure.read(
        '<path d="M4 12h1M13 12a1 1 0 1 1 -2 0a1 1 0 1 1 2 0Z" fill="currentColor" stroke="none"/>',
    );
    expect(dotted.carve(Region.around([12, 12], 2), 0).toString()).toBe(
        '<path d="M4 12L5 12" fill="currentColor" stroke="none"/>',
    );

    // refuse to cut through a solid bigger than a point
    const bar = Figure.read('<path d="M6 12h12v4H6Z" fill="currentColor" stroke="none"/>');
    expect(() => bar.carve(Region.around([12, 12], 2), 0)).toThrow(
        new RangeError("solid part crosses the cut"),
    );
});
