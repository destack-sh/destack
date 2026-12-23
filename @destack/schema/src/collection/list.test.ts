import { expect, test } from "@destack/test";
import { isSameList, pick } from "./list.ts";

test("pick the same item for a key each time", () => {
    const items = ["fox", "owl", "bear"];
    const keys = ["ada", "grace", "alan", ""];

    // read the picks of the keys' FNV-1a hashes
    expect(keys.map((key) => pick(items, key))).toEqual(["owl", "owl", "bear", "owl"]);
});

test("refuse to pick from an empty list", () => {
    expect(() => pick([], "ada")).toThrow(new RangeError("a list of 0 items has no item NaN"));
});

test("compare lists by their items in order", () => {
    // compare a list with itself, a copy, another order, a shorter one and one of equal copies
    const [fox, owl] = [{ name: "fox" }, { name: "owl" }];
    const list = [fox, owl];
    const others = [list, [fox, owl], [owl, fox], [fox], [{ ...fox }, owl]];

    expect(others.map((other) => isSameList(list, other))).toEqual([
        true,
        true,
        false,
        false,
        false,
    ]);
});
