import { expect, test } from "@destack/test";
import { createOrientation } from "./orientation.ts";

test("read portrait on the server", () => {
    const { angle, type } = createOrientation();

    expect([angle(), type()]).toEqual([0, "portrait-primary"]);
});
