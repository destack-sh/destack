import { expect, test } from "@destack/test";
import { Hue } from "./hue.ts";

test("pick a colored hue for a name by its hash", () => {
    // pick each space's hue by its address's FNV-1a hash, gray never among them
    const names = ["@ada", "@ada/work", "@example", "@grace", ""];

    expect(names.map((name) => Hue.of(name))).toEqual([
        "purple",
        "blue",
        "cyan",
        "brown",
        "purple",
    ]);
});
