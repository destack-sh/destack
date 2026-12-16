import { expect, test } from "@destack/test";
import { ShellLayout } from "./layout.ts";

test("resize and fold regions, unfolding to the size set", () => {
    // resize the start, fold it and the end, then unfold the start
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const folded = ShellLayout.toggle(ShellLayout.toggle(resized, "start"), "end");
    const unfolded = ShellLayout.toggle(folded, "start");

    expect({ resized, folded, unfolded }).toEqual({
        resized: { sizes: { start: 320 }, folded: [] },
        folded: { sizes: { start: 320 }, folded: ["start", "end"] },
        unfolded: { sizes: { start: 320 }, folded: ["end"] },
    });
});

test("take a layout's JSON, refusing a region a shell has none of", () => {
    const parsed = [
        { sizes: { end: 280 }, folded: ["start"] },
        { sizes: {}, folded: ["bottom"] },
        { sizes: { top: 280 }, folded: [] },
    ].map((layout) => ShellLayout.schema.safeParse(layout).success);

    expect(parsed).toEqual([true, false, false]);
});
