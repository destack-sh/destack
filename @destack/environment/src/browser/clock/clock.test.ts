import { afterEach, beforeEach, expect, test, vi } from "@destack/test";
import { Deadline } from "../../clock/deadline.ts";
import { BrowserClock } from "./clock.ts";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

test("abort with a timeout after its delay", async () => {
    // abort only once the whole delay passed, as a passed deadline
    const signal = BrowserClock.system.timeout(1000);
    await vi.advanceTimersByTimeAsync(999);
    const early = signal.aborted;
    await vi.advanceTimersByTimeAsync(1);
    expect([early, signal.aborted, Deadline.isPassed(signal)]).toEqual([false, true, true]);
});
