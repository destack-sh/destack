import { expect, test } from "@destack/test";
import { createRemSize, getRemSize, useRemSize } from "./styles.ts";

test("answer the default rem size", () => {
    expect([getRemSize(), createRemSize()(), useRemSize()()]).toEqual([16, 16, 16]);
});
