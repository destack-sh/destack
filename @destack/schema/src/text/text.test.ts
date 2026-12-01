import { expect, test } from "@destack/test";
import { Text } from "./text.ts";

test("order by code units", () => {
    expect(["b", "a", "B", "ä", "a"].toSorted((left, right) => Text.compare(left, right))).toEqual([
        "B",
        "a",
        "a",
        "b",
        "ä",
    ]);
});
