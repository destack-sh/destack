import type { Clock } from "../clock/index.ts";

/** When a task repeats, and what happens to its failures. */
export interface Repetition {
    /** The time between the end of a run and the next one. */
    readonly milliseconds: number;
    /** The clock that times it. */
    readonly clock: Pick<Clock, "sleep">;
    /** Report a failed run, after which the next one still comes. */
    readonly report: (error: unknown) => void;
}

/** Tasks that run on one signal until the group closes, all aborted on the first failure. */
export class TaskGroup implements AsyncDisposable {
    /** Aborts once the group closes, its parent aborts or a task fails. */
    readonly signal: AbortSignal;

    /** Aborts the tasks on close or on the first failure. */
    readonly #controller = new AbortController();

    /** The tasks still running. */
    readonly #tasks = new Set<Promise<void>>();

    /** The first failure not yet thrown, absent while no task failed. */
    #failure: { readonly error: unknown } | undefined;

    /** Open a group, aborted with its parent when given. */
    constructor(parent?: AbortSignal) {
        this.signal =
            parent === undefined
                ? this.#controller.signal
                : AbortSignal.any([parent, this.#controller.signal]);
    }

    /** Open a group nobody joins, which reports its first failure. */
    static detached(parent?: AbortSignal): TaskGroup {
        const group = new TaskGroup(parent);
        group.#controller.signal.addEventListener("abort", () => {
            if (group.#failure !== undefined) {
                globalThis.reportError(group.#failure.error);
            }
        });

        return group;
    }

    /** Run a task on the group's signal, returning the controller that stops it alone. */
    run(task: (signal: AbortSignal) => Promise<void>): AbortController {
        // stop with the group or alone
        const controller = new AbortController();
        const signal = AbortSignal.any([this.signal, controller.signal]);

        // fail the group on any error besides the stop
        const running: Promise<void> = task(signal)
            .catch((error: unknown) => {
                if (error !== signal.reason) {
                    this.#failure ??= { error };
                    this.#controller.abort(error);
                }
            })
            .finally(() => this.#tasks.delete(running));
        this.#tasks.add(running);

        return controller;
    }

    /** Run a task now and after each interval, returning the controller that stops it alone. */
    repeat(
        task: (signal: AbortSignal) => Promise<unknown>,
        { milliseconds, clock, report }: Repetition,
    ): AbortController {
        return this.run(async (signal) => {
            while (!signal.aborted) {
                // report a failure that is not the stop
                await task(signal).catch((error: unknown) => {
                    if (!signal.aborted) {
                        report(error);
                    }
                });

                // wait for the next run
                await clock.sleep(milliseconds, signal);
            }
        });
    }

    /** Wait until every task ends, rethrowing the first failure once. */
    async join(): Promise<void> {
        // wait for the tasks, including those started meanwhile
        while (this.#tasks.size > 0) {
            await Promise.all(this.#tasks);
        }

        // rethrow the first failure once
        const failure = this.#failure;
        this.#failure = undefined;
        if (failure !== undefined) {
            throw failure.error;
        }
    }

    /** Abort the tasks and wait until they end, rethrowing the first failure once. */
    async close(reason?: unknown): Promise<void> {
        this.#controller.abort(reason);
        await this.join();
    }

    /** Close the group. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.close();
    }
}
