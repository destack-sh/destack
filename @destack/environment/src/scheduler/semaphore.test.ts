import { expect, test } from "@destack/test";
import { Semaphore } from "./semaphore.ts";

test("hand over slot to queued waiter", async () => {
    // fill the limit of 1, queue a waiter, finish the first and call run in the same tick
    const semaphore = new Semaphore(1);
    let running = 0;
    let peak = 0;
    const first = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    const order: string[] = [];

    const runFirst = semaphore.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        order.push("first");
        await first.promise;
        running -= 1;
    });
    const runQueued = semaphore.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        order.push("queued");
        await queued.promise;
        running -= 1;
    });

    // end the first task and synchronously enqueue a third before the waiter resumes
    first.resolve();
    const runLate = semaphore.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        order.push("late");
        await late.promise;
        running -= 1;
    });

    // let the queued task finish, then the late task
    await runFirst;
    queued.resolve();
    await runQueued;
    late.resolve();
    await runLate;

    expect(peak).toBe(1);
    expect(order).toEqual(["first", "queued", "late"]);
});
