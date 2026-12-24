import { abortable } from "@destack/environment";
import { test } from "../../src/runner/bun.ts";

test("wait for a signal", async () => {
    await abortable(new Promise(() => {}), new AbortController().signal);
});

test("await a promise", async () => {
    await new Promise(() => {});
});

test("end at once", () => {});
