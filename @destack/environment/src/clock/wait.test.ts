import { afterEach, beforeEach, expect, test, vi } from "@destack/test";
import { abortable, waitAborted, waitUntil, yieldToEventLoop } from "./wait.ts";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

test("wait for an abort", async () => {
    // resolve once the signal aborts
    const controller = new AbortController();
    let isDone = false;
    const waiting = waitAborted(controller.signal).then(() => (isDone = true));
    await Promise.resolve();
    expect(isDone).toBe(false);
    controller.abort();
    await waiting;

    // resolve at once for an aborted signal
    await waitAborted(AbortSignal.abort());
    expect(isDone).toBe(true);
});

test("detach remaining signals on first abort", async () => {
    // count abort listeners on a long-lived signal across repeated short aborts
    const longLived = new AbortController();
    let listeners = 0;
    const add = longLived.signal.addEventListener.bind(longLived.signal);
    const remove = longLived.signal.removeEventListener.bind(longLived.signal);
    longLived.signal.addEventListener = (...entry: Parameters<AbortSignal["addEventListener"]>) => {
        listeners += 1;
        add(...entry);
    };
    longLived.signal.removeEventListener = (
        ...entry: Parameters<AbortSignal["removeEventListener"]>
    ) => {
        listeners -= 1;
        remove(...entry);
    };
    for (let i = 0; i < 100; i += 1) {
        const round = new AbortController();
        const waiting = waitAborted(longLived.signal, round.signal);
        round.abort();
        await waiting;
    }

    expect(listeners).toBe(0);
});

test("yield to waiting tasks", async () => {
    // go on only after the task waiting before the turn ran
    vi.useRealTimers();
    const order: string[] = [];
    setImmediate(() => order.push("task"));
    await yieldToEventLoop();
    order.push("turn");
    expect(order).toEqual(["task", "turn"]);
});

test("wait for a promise or abort", async () => {
    // count the abort listeners a long-lived signal holds
    const stopping = new AbortController();
    const { signal } = stopping;
    let listeners = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...entry: Parameters<AbortSignal["addEventListener"]>) => {
        listeners += 1;
        add(...entry);
    };
    signal.removeEventListener = (...entry: Parameters<AbortSignal["removeEventListener"]>) => {
        listeners -= 1;
        remove(...entry);
    };

    // settle a hundred waits on settled promises first, and fail one
    const settled = await Promise.all(
        Array.from({ length: 100 }, (_, index) =>
            abortable(Promise.resolve(index), signal).then(() => true),
        ),
    );
    const failed = await abortable(Promise.reject(new Error("failed")), signal).then(
        () => "settled",
        (error: unknown) => (error instanceof Error ? error.message : "other"),
    );
    const held = listeners;

    // abort while one still waits, and wait once more on the aborted signal
    const waiting = outcome(abortable(new Promise<number>(() => {}), signal));
    stopping.abort(new Error("stopped"));
    const aborted = await waiting;
    const late = await outcome(abortable(new Promise<number>(() => {}), signal));

    // expect every wait settled, the failure, no listener left behind, and the aborted waits settled
    expect({ settled: settled.length, failed, held, aborted, late }).toEqual({
        settled: 100,
        failed: "failed",
        held: 0,
        aborted: ["error", "Error: stopped"],
        late: ["error", "Error: stopped"],
    });
});

test("settle unless aborted first", async () => {
    // settle as the promise does, or fail with the signal's reason
    const stopping = new AbortController();
    const resolved = await outcome(abortable(Promise.resolve(1), stopping.signal));
    const failed = await outcome(abortable(Promise.reject(new Error("failed")), stopping.signal));
    const pending = outcome(abortable(new Promise(() => {}), stopping.signal));
    stopping.abort(new Error("stopped"));
    const aborted = await outcome(abortable(Promise.resolve(2), stopping.signal));

    // expect each settled by what came first
    expect([resolved, failed, await pending, aborted]).toEqual([
        ["value", 1],
        ["error", "Error: failed"],
        ["error", "Error: stopped"],
        ["error", "Error: stopped"],
    ]);
});

/** Read how a promise settles: its value, or its failure as text. */
function outcome(promise: Promise<unknown>): Promise<readonly [string, unknown]> {
    return promise.then(
        (value) => ["value", value] as const,
        (error: unknown) => ["error", String(error)] as const,
    );
}

test("reach a time a machine slept past within a minute", async () => {
    // sleep eight hours during the third part of a wait
    let time = 0;
    const sleeps: number[] = [];
    const clock = {
        now: () => time,
        sleep: async (milliseconds: number) => {
            sleeps.push(milliseconds);
            time += sleeps.length === 3 ? 8 * 3_600_000 : milliseconds;
        },
    };
    await waitUntil(clock, 3_600_000, new AbortController().signal);

    expect(sleeps).toEqual([60_000, 60_000, 60_000]);
});
