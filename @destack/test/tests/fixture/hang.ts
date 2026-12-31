import { abortable } from "@destack/environment";
import { test } from "../../src/runner/bun.ts";
import { testSimulation } from "../../src/world/index.ts";

test("wait for a signal", async () => {
    await abortable(new Promise(() => {}), new AbortController().signal);
});

test("await a promise", async () => {
    await new Promise(() => {});
});

test("wait for a condition", async () => {
    // beat on the world's clock beside a condition that never passes
    const simulation = testSimulation({ seed: 1, start: 0 });
    const beating = (async () => {
        for (;;) {
            await simulation.clock.sleep(1000);
        }
    })();
    beating.catch(() => {});
    await simulation.until(() => false);
});

test("end at once", () => {});
