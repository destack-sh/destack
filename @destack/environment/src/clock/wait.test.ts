import { afterEach, beforeEach, expect, test, vi } from "@destack/test";
import { abortable, untilAborted, waitAborted, yieldToEventLoop } from "./wait.ts";

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

test("wait until a signal aborts, and at once for an aborted signal", async () => {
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

test("run the tasks waiting on the event loop before a yielded turn goes on", async () => {
    // go on only after the task waiting before the turn ran
    vi.useRealTimers();
    const order: string[] = [];
    setImmediate(() => order.push("task"));
    await yieldToEventLoop();
    order.push("turn");
    expect(order).toEqual(["task", "turn"]);
});

test("wait for a promise or an abort, letting go of the signal once either settles", async () => {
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
            untilAborted(Promise.resolve(index), signal).then(() => true),
        ),
    );
    const failed = await untilAborted(Promise.reject(new Error("failed")), signal).then(
        () => "settled",
        (error: unknown) => (error instanceof Error ? error.message : "other"),
    );
    const held = listeners;

    // abort while one still waits, and wait once more on the aborted signal
    const waiting = untilAborted(new Promise<number>(() => {}), signal).then(() => "aborted");
    stopping.abort();
    const aborted = await waiting;
    const late = await untilAborted(new Promise<number>(() => {}), signal).then(() => "late");

    // expect every wait settled, the failure, no listener left behind, and the aborted waits settled
    expect({ settled: settled.length, failed, held, aborted, late }).toEqual({
        settled: 100,
        failed: "failed",
        held: 0,
        aborted: "aborted",
        late: "late",
    });
});

test("settle with a promise's value or failure, else refuse once the signal aborts first", async () => {
    // settle on a resolving and a failing promise, and refuse a pending one at the abort and an aborted signal at once
    const stopping = new AbortController();
    const resolved = await outcome(abortable(Promise.resolve(1), stopping.signal, refused));
    const failed = await outcome(
        abortable(Promise.reject(new Error("failed")), stopping.signal, refused),
    );
    const pending = outcome(abortable(new Promise(() => {}), stopping.signal, refused));
    stopping.abort();
    const aborted = await outcome(abortable(Promise.resolve(2), stopping.signal, refused));

    // expect each settled by what came first
    expect([resolved, failed, await pending, aborted]).toEqual([
        ["value", 1],
        ["error", "Error: failed"],
        ["error", "Error: refused"],
        ["error", "Error: refused"],
    ]);
});

/** Make the refusal of an aborted wait. */
function refused(): Error {
    return new Error("refused");
}

/** Read how a promise settles: its value, or its failure as text. */
function outcome(promise: Promise<unknown>): Promise<readonly [string, unknown]> {
    return promise.then(
        (value) => ["value", value] as const,
        (error: unknown) => ["error", String(error)] as const,
    );
}
