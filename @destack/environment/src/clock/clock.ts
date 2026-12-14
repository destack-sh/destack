/** A source of the current time, which owners read and wait on. */
export interface Clock {
    /** Read the current time, in UTC epoch milliseconds. */
    readonly now: () => number;
    /** Wait some milliseconds of this clock, rejecting with the signal's reason once it aborts. */
    readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    /** Make a signal aborting with a timeout once some milliseconds of this clock pass. */
    readonly timeout: (milliseconds: number) => AbortSignal;
    /** Run a function once some milliseconds of this clock pass, as the web's setTimeout. */
    readonly setTimeout: (handler: () => void, delay?: number) => number;
    /** Run a function each period of this clock, as the web's setInterval. */
    readonly setInterval: (handler: () => void, delay?: number) => number;
    /** Stop a timer by its handle, as the web's clearTimeout. */
    readonly clearTimeout: (handle?: number) => void;
    /** Stop an interval by its handle, as the web's clearInterval. */
    readonly clearInterval: (handle?: number) => void;
}

/** The longest timer delay, the largest signed 32 bit integer, in milliseconds. */
export const LONGEST_DELAY = 2 ** 31 - 1;

/** Clocks. */
export const Clock: {
    readonly system: Clock;
    readonly monotonic: Pick<Clock, "now">;
    readonly at: (clock: Clock, start: number) => Clock;
} = {
    /** The host's monotonic clock in fractional milliseconds, which durations are measured on. */
    monotonic: { now: () => performance.now() },

    /** The system's clock, waiting on real timers. */
    system: {
        now: () => Date.now(),
        sleep: (milliseconds, signal) =>
            new Promise<void>((resolve, reject) => {
                // refuse a wait already aborted
                if (signal?.aborted === true) {
                    reject(signal.reason);

                    return;
                }

                // chain timers past the longest delay
                let remaining = milliseconds;
                let timer: ReturnType<typeof setTimeout> | undefined;
                const next = () => {
                    const step = Math.min(Math.max(remaining, 0), LONGEST_DELAY);
                    remaining -= step;
                    timer = setTimeout(() => {
                        if (remaining > 0) {
                            next();
                        } else {
                            signal?.removeEventListener("abort", abort);
                            resolve();
                        }
                    }, step);
                };
                const abort = () => {
                    clearTimeout(timer);
                    reject(signal?.reason);
                };
                signal?.addEventListener("abort", abort, { once: true });
                next();
            }),
        timeout: (milliseconds) => AbortSignal.timeout(milliseconds),
        setTimeout: (handler, delay) => Number(setTimeout(handler, delay)),
        setInterval: (handler, delay) => Number(setInterval(handler, delay)),
        clearTimeout: (handle) => clearTimeout(handle),
        clearInterval: (handle) => clearInterval(handle),
    },

    /** Read a clock that reads a moment now and runs on from it as another does. */
    at: (clock, start) => {
        // shift its readings by the distance from now to the moment, its timers unchanged
        const offset = start - clock.now();

        return {
            now: () => clock.now() + offset,
            sleep: (milliseconds, signal) => clock.sleep(milliseconds, signal),
            timeout: (milliseconds) => clock.timeout(milliseconds),
            setTimeout: (handler, delay) => clock.setTimeout(handler, delay),
            setInterval: (handler, delay) => clock.setInterval(handler, delay),
            clearTimeout: (handle) => clock.clearTimeout(handle),
            clearInterval: (handle) => clock.clearInterval(handle),
        };
    },
};
