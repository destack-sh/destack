import { expect, test } from "@destack/test";
import { SimulatedClock } from "../simulation/index.ts";
import { Throttle } from "./throttle.ts";

test("run first and repeated keys at once, waiting only for a newer key within the interval", async () => {
    // pace keys by 100 ms on a simulated clock
    const clock = new SimulatedClock(0);
    const throttle = new Throttle(clock, 100);

    // run the first key and a repeat of it without waiting
    await throttle.pace("a");
    await throttle.pace("a");
    expect(clock.now()).toBe(0);

    // wait the remaining interval for a different key
    let isSettled = false;
    const next = throttle.pace("ab").then(() => {
        isSettled = true;
    });
    clock.advance(40);
    await Promise.resolve();
    expect(isSettled).toBe(false);
    clock.advance(60);
    await next;
    expect(clock.now()).toBe(100);

    // run a later key at once after the interval elapses
    clock.advance(100);
    await throttle.pace("abc");
    expect(clock.now()).toBe(200);
});

test("cancel a waiting key when aborted without advancing the last key", async () => {
    // start with a first key, then abort a second key while it waits
    const clock = new SimulatedClock(0);
    const throttle = new Throttle(clock, 100);
    await throttle.pace("a");
    const stopping = new AbortController();
    const waiting = throttle.pace("ab", stopping.signal);
    clock.advance(30);
    stopping.abort(new Error("superseded"));
    await expect(waiting).rejects.toThrow("superseded");

    // wait only the remaining 70 ms for the next key
    const next = throttle.pace("abc");
    clock.advance(70);
    await next;
    expect(clock.now()).toBe(100);
});
