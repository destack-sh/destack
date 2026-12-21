import { expect, test } from "@destack/test";
import { pick } from "./list.ts";

test("pick the same item for a key each time", () => {
    const items = ["fox", "owl", "bear"];
    const keys = ["ada", "grace", "alan", ""];

    // read the picks of the keys' FNV-1a hashes
    expect(keys.map((key) => pick(items, key))).toEqual(["owl", "owl", "bear", "owl"]);
});

test("refuse to pick from an empty list", () => {
    expect(() => pick([], "ada")).toThrow(new RangeError("a list of 0 items has no item NaN"));
});
