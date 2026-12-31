import { expect, test } from "@destack/test";
import { placeBeside } from "./selection.tsx";

test("place a toolbar beside a selection", () => {
    // place it over a shape in the middle, near each edge and as large as the view
    const view = { width: 800, height: 600 };
    const toolbar = { width: 200, height: 40 };
    const boxes = {
        middle: { x: 350, y: 300, width: 100, height: 100 },
        left: { x: 0, y: 300, width: 100, height: 100 },
        right: { x: 700, y: 300, width: 100, height: 100 },
        top: { x: 350, y: 20, width: 100, height: 100 },
        whole: { x: -50, y: -50, width: 900, height: 700 },
    };

    expect(
        Object.fromEntries(
            Object.entries(boxes).map(([name, box]) => [name, placeBeside(box, toolbar, view)]),
        ),
    ).toEqual({
        middle: { x: 300, y: 224 },
        left: { x: 8, y: 224 },
        right: { x: 592, y: 224 },
        top: { x: 300, y: 192 },
        whole: { x: 300, y: 8 },
    });
});
