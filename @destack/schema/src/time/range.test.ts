import { expect, test } from "@destack/test";
import { DateRange } from "./range.ts";

test("order a range's dates", () => {
    expect([
        DateRange.of("2026-12-24", "2026-12-01"),
        DateRange.of("2026-12-01", "2026-12-24"),
    ]).toEqual([
        { from: "2026-12-01", to: "2026-12-24" },
        { from: "2026-12-01", to: "2026-12-24" },
    ]);
});
