import { expect, test } from "@destack/test";
import { PLATFORM } from "./platform.ts";

test("reserve no handle that the platform publishes under", () => {
    // compare the platform's handles with the reserved handles
    const own = new Set<string>([PLATFORM.handle, ...PLATFORM.publishers]);
    expect(PLATFORM.reserved.filter((handle) => own.has(handle))).toEqual([]);
});
