import { expect, onTestFinished, test, vi } from "@destack/test";
import { waitAborted } from "../clock/wait.ts";
import { TaskGroup } from "./group.ts";

test("end tasks on close", async () => {
    const tasks = new TaskGroup();
    const ended: string[] = [];
    for (const name of ["first", "second"]) {
        tasks.run(async (signal) => {
            await waitAborted(signal);
            ended.push(name);
            signal.throwIfAborted();
        });
    }
    await tasks.close();
    expect(ended).toEqual(["first", "second"]);
});

test("abort the others on a failure", async () => {
    const tasks = new TaskGroup();
    const failure = new Error("broken");
    const aborted = Promise.withResolvers<unknown>();
    tasks.run(async (signal) => {
        await waitAborted(signal);
        aborted.resolve(signal.reason);
        signal.throwIfAborted();
    });
    tasks.run(() => Promise.reject(failure));

    // fail the group with the first failure, which aborts the other task
    await expect(tasks.join()).rejects.toBe(failure);
    expect(await aborted.promise).toBe(failure);
});

test("throw a failure once across join and dispose", async () => {
    // fail a task, then join the group in a scope that disposes it
    const failure = new Error("broken");
    const run = async () => {
        await using tasks = new TaskGroup();
        tasks.run(() => Promise.reject(failure));
        await tasks.join();
    };

    // expect the failure itself, not wrapped with itself by the disposal
    await expect(run()).rejects.toBe(failure);
});

test("stop with the parent", async () => {
    const parent = new AbortController();
    const tasks = new TaskGroup(parent.signal);
    tasks.run(async (signal) => {
        await waitAborted(signal);
        signal.throwIfAborted();
    });
    parent.abort();
    await tasks.join();
    expect(tasks.signal.reason).toBe(parent.signal.reason);
});

test("fail with a task's other abort", async () => {
    const tasks = new TaskGroup();
    const other = new AbortController();
    other.abort();
    tasks.run(async () => {
        other.signal.throwIfAborted();
    });
    await expect(tasks.join()).rejects.toBe(other.signal.reason);
});

test("stop one task on its own abort", async () => {
    const tasks = new TaskGroup();
    const ended: string[] = [];
    const run = (name: string) =>
        tasks.run(async (signal) => {
            await waitAborted(signal);
            ended.push(name);
            signal.throwIfAborted();
        });
    const first = run("first");
    run("second");
    first.abort();
    await Promise.resolve();
    expect({ ended, isAborted: tasks.signal.aborted }).toEqual({
        ended: ["first"],
        isAborted: false,
    });
    await tasks.close();
    expect(ended).toEqual(["first", "second"]);
});

test("report a detached group's failure", async () => {
    // keep what is reported
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());

    // stop one group with its parent and fail another
    const parent = new AbortController();
    const stopped = TaskGroup.detached(parent.signal);
    stopped.run(async (signal) => {
        await waitAborted(signal);
        signal.throwIfAborted();
    });
    parent.abort();
    await stopped.join();
    const failure = new Error("broken");
    const failed = TaskGroup.detached();
    failed.run(() => Promise.reject(failure));
    await expect(failed.join()).rejects.toBe(failure);

    // expect the failure alone
    expect(reported).toEqual([failure]);
});
