import { expect, test } from "@destack/test";
import { Figure, Path, Region } from "./path.ts";

test("parse every command and write it absolute", () => {
    // lines, a close, a relative move, cubics, a smooth cubic, quadratics, a smooth quadratic, an arc
    const path = Path.parse("M2 3h4v2l1 1H2V3zm8 7c1 1 2 2 3 3s2 0 3 1q1 1 2 0t2 0a2 2 0 0 1 2 2Z");
    expect(path.toString()).toBe(
        "M2 3L6 3L6 5L7 6L2 6L2 3ZM10 10C11 11 12 12 13 13C14 14 15 13 16 14C16.67 14.67 17.33 14.67 18 14C18.67 13.33 19.33 13.33 20 14A2 2 0 0 1 22 16L10 10Z",
    );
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
            .cut(Region.around([12, 12], 2))
            .toString(),
    ).toBe("M2 12L10 12M14 12L22 12");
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
    expect(dotted.carve(Region.around([12, 12], 2)).toString()).toBe(
        '<path d="M4 12L5 12" fill="currentColor" stroke="none"/>',
    );

    // refuse to cut through a solid bigger than a point
    const bar = Figure.read('<path d="M6 12h12v4H6Z" fill="currentColor" stroke="none"/>');
    expect(() => bar.carve(Region.around([12, 12], 2))).toThrow(
        new RangeError("solid part crosses the cut"),
    );
});
