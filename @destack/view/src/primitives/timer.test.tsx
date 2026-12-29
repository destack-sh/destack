import { testWorld } from "../test/browser.ts";
import { nth } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush, onCleanup } from "solid-js";
import { createPageRoot, renderHook } from "../test/dom.ts";
import {
    createIntervalCounter,
    createPolled,
    createTimeoutLoop,
    createTimer,
    makeTaskLoop,
    makeTimer,
} from "./timer.ts";

test("run a timeout", async () => {
    const { simulation, tab } = testWorld();
    let count = 0;
    makeTimer(() => count++, 100, "timeout", tab.clock);
    await simulation.sleep(50);
    const early = count;
    await simulation.sleep(60);
    const fired = count;
    await simulation.sleep(200);

    expect([early, fired, count]).toEqual([0, 1, 1]);
});

test("run an interval", async () => {
    const { simulation, tab } = testWorld();
    let count = 0;
    const clear = makeTimer(() => count++, 100, "interval", tab.clock);
    await simulation.sleep(350);
    const fired = count;
    clear();
    await simulation.sleep(300);

    expect([fired, count]).toEqual([3, 3]);
});

test("run a task again only after it settles", async () => {
    // leave the first run unanswered over several delays
    const { simulation, tab } = testWorld();
    const answers: PromiseWithResolvers<void>[] = [];
    const run = () => {
        const answer = Promise.withResolvers<void>();
        answers.push(answer);

        return answer.promise;
    };
    const stop = makeTaskLoop(run, 100, tab.clock);
    await simulation.sleep(350);
    const waiting = answers.length;

    // answer it, and wait a delay for the next run
    nth(answers, 0).resolve();
    await simulation.sleep(90);
    const early = answers.length;
    await simulation.sleep(20);
    const next = answers.length;

    // stop, and answer the second run
    stop();
    nth(answers, 1).resolve();
    await simulation.sleep(300);
    expect({ waiting, early, next, stopped: answers.length }).toEqual({
        waiting: 1,
        early: 1,
        next: 2,
        stopped: 2,
    });
});

test("stop on cleanup", async () => {
    const { simulation, tab } = testWorld();
    let count = 0;
    const dispose = createPageRoot((disposeRoot) => {
        onCleanup(makeTimer(() => count++, 100, "interval", tab.clock));

        return disposeRoot;
    }, tab);
    await simulation.sleep(150);
    dispose();
    await simulation.sleep(200);

    expect(count).toBe(1);
});

test("stop on root disposal", async () => {
    const { simulation, tab } = testWorld();
    let timeouts = 0;
    let intervals = 0;
    const { cleanup } = renderHook(
        () => {
            createTimer(() => timeouts++, 20, "timeout");
            createTimer(() => intervals++, 20, "interval");
        },
        { environment: tab },
    );
    cleanup();
    await simulation.sleep(50);

    expect([timeouts, intervals]).toEqual([0, 0]);
});

test("run until disposed", async () => {
    const { simulation, tab } = testWorld();
    let timeouts = 0;
    let intervals = 0;
    const dispose = createPageRoot((disposeRoot) => {
        createTimer(() => timeouts++, 100, "timeout");
        createTimer(() => intervals++, 100, "interval");

        return disposeRoot;
    }, tab);
    const counts: number[][] = [];
    for (const step of [50, 100, 100]) {
        await simulation.sleep(step);
        counts.push([timeouts, intervals]);
    }
    dispose();
    await simulation.sleep(100);
    counts.push([timeouts, intervals]);

    expect(counts).toEqual([
        [0, 0],
        [1, 1],
        [1, 2],
        [1, 2],
    ]);
});

test("pause while false", async () => {
    const { simulation, tab } = testWorld();
    // pause right away, then resume
    let timeouts = 0;
    let intervals = 0;
    const [isPaused, setIsPaused] = createSignal(false);
    const [delay, setDelay] = createSignal(50);
    const dispose = createPageRoot((disposeRoot) => {
        createTimer(
            () => timeouts++,
            () => !isPaused() && delay(),
            "timeout",
        );
        createTimer(
            () => intervals++,
            () => !isPaused() && delay(),
            "interval",
        );

        return disposeRoot;
    }, tab);
    setIsPaused(true);
    await simulation.sleep(300);
    setIsPaused(false);
    const resumed = [timeouts, intervals];

    // pause again, then resume at a longer delay
    setIsPaused(true);
    await simulation.sleep(100);
    setIsPaused(false);
    setDelay(100);
    flush();
    await simulation.sleep(10);
    const early = [timeouts, intervals];
    await simulation.sleep(160);
    dispose();

    expect([resumed, early, [timeouts, intervals]]).toEqual([
        [0, 0],
        [0, 0],
        [1, 1],
    ]);
});

test("restart an interval", async () => {
    const { simulation, tab } = testWorld();
    let count = 0;
    const [delay, setDelay] = createSignal<number | false>(100);
    const dispose = createPageRoot((disposeRoot) => {
        createTimer(() => count++, delay, "interval");

        return disposeRoot;
    }, tab);
    flush();
    await simulation.sleep(100);
    const first = count;
    setDelay(false);
    flush();
    await simulation.sleep(500);
    const paused = count;
    setDelay(100);
    flush();
    await simulation.sleep(100);
    dispose();

    expect([first, paused, count]).toEqual([1, 1, 2]);
});

test("loop timeouts", async () => {
    const { simulation, tab } = testWorld();
    let count = 0;
    const dispose = createPageRoot((disposeRoot) => {
        createTimeoutLoop(() => count++, 100);

        return disposeRoot;
    }, tab);
    await simulation.sleep(350);
    const fired = count;
    dispose();
    await simulation.sleep(200);

    expect([fired, count]).toEqual([3, 3]);
});

test("read new delays between runs", async () => {
    const { simulation, tab } = testWorld();
    // change the delay mid-wait
    let count = 0;
    const [delay, setDelay] = createSignal(100);
    const dispose = createPageRoot((disposeRoot) => {
        createTimeoutLoop(() => count++, delay);

        return disposeRoot;
    }, tab);
    flush();
    await simulation.sleep(100);
    setDelay(200);
    flush();

    // finish the running wait, then wait the new delay
    await simulation.sleep(100);
    const second = count;
    flush();
    await simulation.sleep(199);
    const early = count;
    await simulation.sleep(1);
    dispose();

    expect([second, early, count]).toEqual([2, 2, 3]);
});

test("stop and restart a loop", async () => {
    const { simulation, tab } = testWorld();
    // stop after the run reading false
    let count = 0;
    const [delay, setDelay] = createSignal<number | false>(100);
    const dispose = createPageRoot((disposeRoot) => {
        createTimeoutLoop(() => count++, delay);

        return disposeRoot;
    }, tab);
    flush();
    await simulation.sleep(100);
    setDelay(false);
    flush();
    await simulation.sleep(100);
    const last = count;
    flush();
    await simulation.sleep(500);
    const stopped = count;

    // restart on a number
    setDelay(100);
    flush();
    await simulation.sleep(200);
    dispose();

    expect([last, stopped, count]).toEqual([2, 2, 4]);
});

test("poll a computation", async () => {
    const { simulation, tab } = testWorld();
    let calls = 0;
    const { polled, dispose } = createPageRoot(
        (disposeRoot) => ({
            polled: createPolled(() => ++calls, 100),
            dispose: disposeRoot,
        }),
        tab,
    );
    const values = [polled()];
    for (let tick = 0; tick < 2; tick++) {
        await simulation.sleep(100);
        flush();
        values.push(polled());
    }
    dispose();
    await simulation.sleep(100);
    flush();

    expect([...values, polled(), calls]).toEqual([1, 2, 3, 3, 3]);
});

test("poll on dependency change", async () => {
    const { tab } = testWorld();
    const [source, setSource] = createSignal(0);
    const { polled, dispose } = createPageRoot(
        (disposeRoot) => ({
            polled: createPolled(source, 100),
            dispose: disposeRoot,
        }),
        tab,
    );
    const before = polled();
    setSource(1);
    flush();
    const after = polled();
    dispose();

    expect([before, after]).toEqual([0, 1]);
});

test("seed the first poll", async () => {
    const { tab } = testWorld();
    const { polled, dispose } = createPageRoot(
        (disposeRoot) => ({
            polled: createPolled((previous: number) => previous + 1, 100, 10),
            dispose: disposeRoot,
        }),
        tab,
    );
    const value = polled();
    dispose();

    expect(value).toBe(11);
});

test("poll at a reactive delay", async () => {
    const { simulation, tab } = testWorld();
    let calls = 0;
    const [delay, setDelay] = createSignal(100);
    const { polled, dispose } = createPageRoot(
        (disposeRoot) => ({
            polled: createPolled(() => ++calls, delay),
            dispose: disposeRoot,
        }),
        tab,
    );
    const values = [polled()];
    flush();
    await simulation.sleep(100);
    flush();
    values.push(polled());
    setDelay(50);
    flush();
    await simulation.sleep(50);
    flush();
    values.push(polled());
    dispose();

    expect(values).toEqual([1, 2, 3]);
});

test("poll before first read", async () => {
    const { simulation, tab } = testWorld();
    let calls = 0;
    const { polled, dispose } = createPageRoot(
        (disposeRoot) => ({
            polled: createPolled(() => ++calls, 100),
            dispose: disposeRoot,
        }),
        tab,
    );
    await simulation.sleep(100);
    flush();
    await simulation.sleep(100);
    flush();
    const value = polled();
    dispose();

    expect(value).toBe(3);
});

test("count delays", async () => {
    const { simulation, tab } = testWorld();
    // count at a fixed delay
    const fixed = createPageRoot(
        (disposeRoot) => ({
            count: createIntervalCounter(100),
            dispose: disposeRoot,
        }),
        tab,
    );
    const counts = [fixed.count()];
    await simulation.sleep(100);
    flush();
    counts.push(fixed.count());
    fixed.dispose();

    // count at a delay that shortens
    const [delay, setDelay] = createSignal(100);
    const reactive = createPageRoot(
        (disposeRoot) => ({
            count: createIntervalCounter(delay),
            dispose: disposeRoot,
        }),
        tab,
    );
    flush();
    await simulation.sleep(100);
    flush();
    counts.push(reactive.count());
    setDelay(50);
    flush();
    await simulation.sleep(50);
    flush();
    counts.push(reactive.count());
    reactive.dispose();

    expect(counts).toEqual([0, 1, 1, 2]);
});
