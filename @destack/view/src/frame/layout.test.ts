import { expect, test } from "@destack/test";
import { ShellLayout } from "./layout.ts";

test("resize and fold regions, unfolding to the size set", () => {
    // resize the start, fold it and the end, then unfold the start
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const start = ShellLayout.toggle(resized, "start");
    const folded = ShellLayout.toggle(start, "end");
    const unfolded = ShellLayout.toggle(folded, "start");

    expect({ resized, folded, unfolded }).toEqual({
        resized: { sizes: { start: 320 }, folded: [], mode: "all" },
        folded: {
            sizes: { start: 320 },
            folded: ["start", "end"],
            mode: "all",
        },
        unfolded: { sizes: { start: 320 }, folded: ["end"], mode: "all" },
    });
});

test("focus on the content and back, keeping the arrangement", () => {
    // focus a resized layout, then show its regions again
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const focused = ShellLayout.toggleFocus(resized);
    const back = ShellLayout.toggleFocus(focused);

    expect({ focused, back }).toEqual({
        focused: { sizes: { start: 320 }, folded: [], mode: "focus" },
        back: { sizes: { start: 320 }, folded: [], mode: "all" },
    });
});

test("take a layout's JSON, refusing a region a shell has none of", () => {
    const parsed = [
        { sizes: { end: 280 }, folded: ["start"], mode: "all" },
        { sizes: {}, folded: ["bottom"], mode: "focus" },
        { sizes: { top: 280 }, folded: [], mode: "all" },
    ].map((layout) => ShellLayout.schema.safeParse(layout).success);

    expect(parsed).toEqual([true, false, false]);
});
