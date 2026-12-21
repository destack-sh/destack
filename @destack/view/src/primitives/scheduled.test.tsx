import { testWorld } from "../test/browser.ts";
import { expect, test } from "@destack/test";
import { createRoot, createSignal, flush } from "solid-js";
import { createEffect } from "../solid/effect.ts";
import {
    createScheduled,
    debounce,
    leading,
    leadingAndTrailing,
    type ScheduleCallback,
    scheduleIdle,
    throttle,
} from "./scheduled.ts";

test("debounce", async () => {
    const { simulation, tab } = testWorld();
    // call twice, then once more and clear
    const values: number[] = [];
    const { trigger, dispose } = createRoot((disposeRoot) => ({
        trigger: debounce((value: number) => values.push(value), 20, tab.clock),
        dispose: disposeRoot,
    }));
    trigger(5);
    trigger(1);
    await simulation.sleep(50);
    trigger(7);
    trigger.clear();
    await simulation.sleep(50);
    dispose();

    expect(values).toEqual([1]);
});

test("throttle", async () => {
    const { simulation, tab } = testWorld();
    // call twice, then clear a call, then clean one up with its root
    const values: number[] = [];
    const trigger = throttle((value: number) => values.push(value), 20, tab.clock);
    trigger(5);
    trigger(1);
    await simulation.sleep(50);
    trigger(7);
    trigger.clear();
    await simulation.sleep(50);
    createRoot((disposeRoot) => {
        throttle((value: number) => values.push(value), 20, tab.clock)(9);
        disposeRoot();
    });
    await simulation.sleep(50);

    expect(values).toEqual([1]);
});

test("run leading edges", async () => {
    const { simulation, tab } = testWorld();
    // call a leading debounce and a leading throttle three times around a wait
    const observed: number[][] = [];
    for (const schedule of [debounce, throttle] satisfies ScheduleCallback[]) {
        const values: number[] = [];
        const trigger = leading(schedule, (value: number) => values.push(value), 20, tab.clock);
        trigger(5);
        trigger(10);
        await simulation.sleep(50);
        trigger(15);
        trigger.clear();
        trigger(20);
        observed.push(values);
    }

    expect(observed).toEqual([
        [5, 15, 20],
        [5, 15, 20],
    ]);
});

test("run leading and trailing edges", async () => {
    const { simulation, tab } = testWorld();
    const observed: { calls: number; values: number[] }[] = [];
    for (const schedule of [debounce, throttle] satisfies ScheduleCallback[]) {
        // call once, which runs once
        let calls = 0;
        const single = leadingAndTrailing(schedule, () => calls++, 10, tab.clock);
        single();
        await simulation.sleep(30);

        // call several times within the wait, which runs both edges
        const values: number[] = [];
        const trigger = leadingAndTrailing(
            schedule,
            (value: number) => values.push(value),
            20,
            tab.clock,
        );
        trigger(5);
        trigger(1);
        trigger(10);
        await simulation.sleep(25);
        trigger(15);
        trigger.clear();
        trigger(20);
        observed.push({ calls, values });
    }

    expect(observed).toEqual([
        { calls: 1, values: [5, 10, 15, 20] },
        { calls: 1, values: [5, 10, 15, 20] },
    ]);
});

test("restart a debounce", async () => {
    const { simulation, tab } = testWorld();
    const values: number[] = [];
    const trigger = leadingAndTrailing(
        debounce,
        (value: number) => values.push(value),
        20,
        tab.clock,
    );
    trigger(5);
    trigger(1);
    await simulation.sleep(15);
    trigger(1);
    trigger(10);
    const during = [...values];
    await simulation.sleep(25);

    expect([during, values]).toEqual([[5], [5, 10]]);
});

test("run leading after dispose", async () => {
    const { tab } = testWorld();
    const values: number[] = [];
    createRoot((disposeRoot) => {
        const first = leading(throttle, (value: number) => values.push(value), 150, tab.clock);
        const second = leadingAndTrailing(
            debounce,
            (value: number) => values.push(value),
            150,
            tab.clock,
        );
        first(5);
        second(6);
        disposeRoot();
        first(10);
        second(11);
    });

    expect(values).toEqual([5, 6, 10, 11]);
});

test("schedule on idle", async () => {
    // call twice before an idle period, then once more and clear
    const { simulation, tab } = testWorld();
    const values: number[] = [];
    const trigger = scheduleIdle((value: number) => values.push(value), 100, tab.display);
    trigger(5);
    trigger(1);
    await simulation.sleep(1);
    trigger(7);
    trigger.clear();
    await simulation.sleep(1);

    expect(values).toEqual([1]);
});

test("mark a gate dirty", () => {
    let invalidate: (() => void) | undefined;
    const scheduled = createScheduled((callback) => {
        invalidate = callback;

        return () => {};
    });
    const before = scheduled();
    invalidate?.();

    expect([before, scheduled()]).toEqual([false, true]);
});

test("rerun gated computations", () => {
    // track the gate from two effects
    let invalidate: (() => void) | undefined;
    const first: boolean[] = [];
    const second: boolean[] = [];
    const [track, trigger] = createSignal(undefined, { equals: false });
    const dispose = createRoot((disposeRoot) => {
        const scheduled = createScheduled((callback) => {
            invalidate = callback;

            return () => {};
        });
        for (const values of [first, second]) {
            createEffect(
                () => {
                    track();

                    return scheduled();
                },
                (value) => {
                    values.push(value);
                },
            );
        }

        return disposeRoot;
    });
    flush();

    // rerun clean on other changes, and dirty once the schedule fires
    trigger(undefined);
    flush();
    invalidate?.();
    flush();
    dispose();

    expect([first, second]).toEqual([
        [false, false, true],
        [false, false, true],
    ]);
});

test("gate on a debounce", async () => {
    const { simulation, tab } = testWorld();
    // gate one effect on a debounce and one on a leading debounce
    const [track, trigger] = createSignal(undefined, { equals: false });
    const trailing: boolean[] = [];
    const first: boolean[] = [];
    const dispose = createRoot((disposeRoot) => {
        const debounced = createScheduled((callback) => debounce(callback, 20, tab.clock));
        const leadingEdge = createScheduled((callback) =>
            leading(debounce, callback, 20, tab.clock),
        );
        createEffect(
            () => {
                track();

                return debounced();
            },
            (value) => {
                trailing.push(value);
            },
        );
        createEffect(
            () => {
                track();

                return leadingEdge();
            },
            (value) => {
                first.push(value);
            },
        );

        return disposeRoot;
    });
    flush();
    trigger(undefined);
    flush();
    await simulation.sleep(50);
    flush();
    dispose();

    expect([trailing, first]).toEqual([
        [false, false, true],
        [true, false],
    ]);
});

test("cancel on dispose", async () => {
    const { simulation, tab } = testWorld();
    const [track, trigger] = createSignal(undefined, { equals: false });
    const values: boolean[] = [];
    const dispose = createRoot((disposeRoot) => {
        const scheduled = createScheduled((callback) => debounce(callback, 10_000, tab.clock));
        createEffect(
            () => {
                track();

                return scheduled();
            },
            (value) => {
                values.push(value);
            },
        );

        return disposeRoot;
    });
    flush();
    trigger(undefined);
    flush();
    dispose();
    await simulation.sleep(20_000);

    expect(values).toEqual([false, false]);
});
