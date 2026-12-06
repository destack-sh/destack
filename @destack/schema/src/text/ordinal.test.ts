import { expect, test } from "@destack/test";
import { Ordinal } from "./ordinal.ts";

test("order by code units", () => {
    expect(
        ["b", "a", "B", "ä", "a"].toSorted((left, right) => Ordinal.compare(left, right)),
    ).toEqual(["B", "a", "a", "b", "ä"]);
});
