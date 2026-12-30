import { expect, test } from "@destack/test";
import { Localization } from "../localization/index.ts";
import { BYTES } from "./size.ts";

test("write sizes in bytes", () => {
    const locale = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });
    const sizes = [0, 1, 999, 1000, 999_949, 999_950, 5_000_000_000, 2e15];
    expect(sizes.map((size) => locale.number(size, BYTES))).toEqual([
        "0 bytes",
        "1 byte",
        "999 bytes",
        "1 kB",
        "999.9 kB",
        "1 MB",
        "5 GB",
        "2,000 TB",
    ]);
});
