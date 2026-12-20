import { expect, test } from "@destack/test";
import { found } from "./map.ts";

test("read a present key, and refuse a missing one", () => {
    // read one key, then a missing text key and a missing object key
    const map = new Map<unknown, number>([["one", 1]]);

    // expect the value, then the text key quoted
    expect(found(map, "one")).toEqual(1);
    expect(() => found(map, "two")).toThrow(
        new RangeError("a map of 1 entries is missing required key 'two'"),
    );
    expect(() => found(map, {})).toThrow(
        new RangeError("a map of 1 entries is missing a required key"),
    );
});
