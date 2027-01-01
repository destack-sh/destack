import { expect, test } from "@destack/test";
import { AnnotationArea } from "./area.tsx";

test("fit an area in a smaller window", () => {
    // place one area in windows of its size, narrower than it, and short of its place
    const area = { x: 500, y: 300, width: 400, height: 200 };

    expect([
        AnnotationArea.fit(area, { width: 1000, height: 600 }),
        AnnotationArea.fit(area, { width: 300, height: 600 }),
        AnnotationArea.fit(area, { width: 700, height: 250 }),
    ]).toEqual([
        area,
        { x: 0, y: 300, width: 300, height: 200 },
        { x: 300, y: 50, width: 400, height: 200 },
    ]);
});

test("start an area inside the screen", () => {
    expect(AnnotationArea.start({ width: 1285, height: 800 })).toEqual({
        x: 129,
        y: 80,
        width: 1028,
        height: 640,
    });
});
