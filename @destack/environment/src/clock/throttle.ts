import type { Clock } from "./clock.ts";

/** Pace consecutive calls by key: the first and repeated keys run at once, newer keys wait. */
export class Throttle {
    /** The clock measuring gaps and sleeps. */
    readonly #clock: Clock;
    /** Minimum gap between calls of different keys, in milliseconds. */
    readonly #interval: number;
    /** The last call's key and monotonic start time. */
    #last: { readonly key: string; readonly at: number } | undefined;

    /** Pace calls over a clock by an interval in milliseconds. */
    constructor(clock: Clock, interval: number) {
        this.#clock = clock;
        this.#interval = interval;
    }

    /** Wait until the interval since the previous key's start elapses, unless aborted. */
    async pace(key: string, signal?: AbortSignal): Promise<void> {
        // wait only when a different key follows within the interval
        const previous = this.#last;
        if (previous !== undefined && previous.key !== key) {
            const wait = this.#interval - (this.#clock.now() - previous.at);
            if (wait > 0) {
                await this.#clock.sleep(wait, signal);
            }
        }
        this.#last = { key, at: this.#clock.now() };
    }
}
