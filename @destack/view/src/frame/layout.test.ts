import { expect, test } from "@destack/test";
import { ShellLayout } from "./layout.ts";

test("resize and fold regions, unfolding to the size set", () => {
    // resize the start, fold it and the end, then unfold the start
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const start = ShellLayout.toggle(resized, "start", false);
    const folded = ShellLayout.toggle(start, "end", false);
    const unfolded = ShellLayout.toggle(folded, "start", false);

    expect({ resized, folded, unfolded }).toEqual({
        resized: { sizes: { start: 320 }, regions: {}, mode: "all" },
        folded: {
            sizes: { start: 320 },
            regions: { start: "folded", end: "folded" },
            mode: "all",
        },
        unfolded: { sizes: { start: 320 }, regions: { end: "folded" }, mode: "all" },
    });
});

test("fold an empty region", () => {
    // open the empty end, then fold it again
    const layout = ShellLayout.of();
    const opened = ShellLayout.toggle(layout, "end", true);
    const folded = ShellLayout.toggle(opened, "end", true);
    const states = [layout, opened, folded].map((each) =>
        [true, false].map((isEmpty) => ShellLayout.isFolded(each, "end", isEmpty)),
    );

    expect({ opened, folded, states }).toEqual({
        opened: { sizes: {}, regions: { end: "open" }, mode: "all" },
        folded: layout,
        states: [
            [true, false],
            [false, false],
            [true, false],
        ],
    });
});

test("focus on the content and back, keeping the arrangement", () => {
    // focus a resized layout, then show its regions again
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const focused = ShellLayout.toggleFocus(resized);
    const back = ShellLayout.toggleFocus(focused);

    expect({ focused, back }).toEqual({
        focused: { sizes: { start: 320 }, regions: {}, mode: "focus" },
        back: { sizes: { start: 320 }, regions: {}, mode: "all" },
    });
});

test("take a layout's JSON, refusing a region a shell has none of", () => {
    const parsed = [
        { sizes: { end: 280 }, regions: { start: "folded" }, mode: "all" },
        { sizes: {}, regions: { bottom: "folded" }, mode: "focus" },
        { sizes: { top: 280 }, regions: {}, mode: "all" },
    ].map((layout) => ShellLayout.schema.safeParse(layout).success);

    expect(parsed).toEqual([true, false, false]);
});
