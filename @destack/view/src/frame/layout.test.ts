import { expect, test } from "@destack/test";
import { ShellLayout } from "./layout.ts";

test("resize and fold regions, unfolding to the size set", () => {
    // resize the start, fold it and the bottom, then unfold the start
    const resized = ShellLayout.resize(ShellLayout.of(), "start", 320);
    const folded = ShellLayout.toggle(ShellLayout.toggle(resized, "start"), "bottom");
    const unfolded = ShellLayout.toggle(folded, "start");

    expect({ resized, folded, unfolded }).toEqual({
        resized: { sizes: { start: 320 }, folded: [], alignment: "center" },
        folded: { sizes: { start: 320 }, folded: ["start", "bottom"], alignment: "center" },
        unfolded: { sizes: { start: 320 }, folded: ["bottom"], alignment: "center" },
    });
});

test("step the bottom on, across, then off, and a side off and on beside it", () => {
    // step the bottom from folded three times, and the start twice beside a bottom running across
    const folded = ShellLayout.toggle(ShellLayout.of(), "bottom");
    const bottoms = [1, 2, 3].map((steps) =>
        Array.from({ length: steps }).reduce<ShellLayout>(
            (layout) => ShellLayout.cycle(layout, "bottom"),
            folded,
        ),
    );
    const start = ShellLayout.cycle(ShellLayout.align(ShellLayout.of(), "justify"), "start");

    expect({ bottoms, starts: [start, ShellLayout.cycle(start, "start")] }).toEqual({
        bottoms: [
            { sizes: {}, folded: [], alignment: "center" },
            { sizes: {}, folded: [], alignment: "justify" },
            { sizes: {}, folded: ["bottom"], alignment: "center" },
        ],
        starts: [
            { sizes: {}, folded: ["start"], alignment: "justify" },
            { sizes: {}, folded: [], alignment: "justify" },
        ],
    });
});

test("take a layout's JSON, refusing a region or an alignment a shell has none of", () => {
    const parsed = [
        { sizes: { end: 280 }, folded: ["bottom"], alignment: "justify" },
        { sizes: { top: 280 }, folded: [], alignment: "center" },
        { sizes: {}, folded: [], alignment: "start" },
    ].map((layout) => ShellLayout.schema.safeParse(layout).success);

    expect(parsed).toEqual([true, false, false]);
});
