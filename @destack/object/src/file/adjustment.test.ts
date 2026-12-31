import { expect, test } from "@destack/test";
import { ImageAdjustment } from "./adjustment.ts";

test("read the factors of an image", () => {
    // read an image as it is, then at both ends
    const read = [0, -1, 1].map((shift) =>
        ImageAdjustment.factors({ exposure: shift, contrast: shift, saturation: shift }),
    );

    expect(read).toEqual([
        { brightness: 1, contrast: 1, saturation: 1 },
        { brightness: 0.5, contrast: 0.5, saturation: 0 },
        { brightness: 2, contrast: 2, saturation: 2 },
    ]);
});
