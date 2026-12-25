import { expect, test } from "@destack/test";
import { TestCode } from "./code.ts";

test("join the codes of a run's processes", () => {
    // report a failure before a run without a test, and that one only where no process ran any
    expect(
        [[], [0], [5], [5, 0], [5, 5], [5, 1], [0, 139, 1]].map((codes) => TestCode.join(codes)),
    ).toEqual([0, 0, 5, 0, 5, 1, 139]);
});
