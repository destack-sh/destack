/** Concurrency semaphore bounding simultaneous executions of an async task. */
export class Semaphore {
    /** Maximum concurrent acquisitions allowed. */
    readonly #limit: number;
    /** Currently held acquisitions. */
    #active = 0;
    /** Queued waiters awaiting a released slot. */
    readonly #waiters: (() => void)[] = [];

    /** Create a semaphore capped at `limit` concurrent acquisitions. */
    constructor(limit: number) {
        this.#limit = Math.max(1, limit);
    }

    /** Run `task` while holding one slot of this semaphore. */
    async run<Value>(task: () => Promise<Value>): Promise<Value> {
        // acquire a free slot or wait for a direct handover from a finishing caller
        if (this.#active < this.#limit) {
            this.#active += 1;
        } else {
            await new Promise<void>((resolve) => {
                this.#waiters.push(resolve);
            });
        }

        // execute task and hand the slot directly to the next waiter when queued
        try {
            return await task();
        } finally {
            const next = this.#waiters.shift();
            if (next !== undefined) {
                next();
            } else {
                this.#active -= 1;
            }
        }
    }
}
