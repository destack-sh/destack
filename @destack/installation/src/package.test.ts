import { expect, test } from "@destack/test";
import { exportTitle } from "./package.ts";

test("read the title of an export", () => {
    // read the names that a command and a browser give a file
    const names = [
        "plans.destack",
        "plans-2026-12-30.destack",
        "plans-2026-12-30-2.destack",
        "plans-2026-12-30 (1).DESTACK",
        "plans-2026-12-30",
        "plans-2026.destack",
    ];
    expect(names.map((name) => exportTitle(name))).toEqual([
        "plans",
        "plans",
        "plans",
        "plans",
        "plans",
        "plans-2026",
    ]);
});
