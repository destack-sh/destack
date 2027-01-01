import { expect, test } from "vitest";
import { pathAround } from "./scrim.tsx";

test("leave a box out of the window, round at its corners", () => {
    const path = pathAround(
        { width: 800, height: 600 },
        { left: 100, top: 50, right: 790, bottom: 590 },
        [8, 0, 12, 4],
    );

    // go around the window, then clockwise around the box
    expect(path).toBe(
        "M0 0H800V600H0Z" +
            "M108 50H790A0 0 0 0 1 790 50V578A12 12 0 0 1 778 590H104A4 4 0 0 1 100 586V58A8 8 0 0 1 108 50Z",
    );
});
