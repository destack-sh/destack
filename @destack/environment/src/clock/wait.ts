import type { Clock } from "./clock.ts";
import { abortTrace } from "./trace.ts";

/** The runtime's `setImmediate` on Bun and Node, absent in browsers. */
const SET_IMMEDIATE = loadSetImmediate();

/** The longest a machine that slept past a time goes on waiting for it, in milliseconds. */
const LONGEST_LATENESS = 60_000;

/** Wait until any of the signals aborts, resolving at once if one already did. */
export function waitAborted(...signals: readonly AbortSignal[]): Promise<void> {
    return new Promise((resolve) => {
        // resolve at once when any signal already aborted
        if (signals.some((signal) => signal.aborted)) {
            resolve();
        }
        // resolve on the first abort and remove every remaining listener
        else {
            const done = () => {
                for (const signal of signals) {
                    signal.removeEventListener("abort", done);
                }
                resolve();
            };
            for (const signal of signals) {
                signal.addEventListener("abort", done, { once: true });
            }
        }
    });
}

/** Settle as a promise, or reject once the signal aborts. */
export function abortable<Value>(
    promise: PromiseLike<Value>,
    signal: AbortSignal,
    refuse: () => unknown = () => signal.reason,
): Promise<Value> {
    // record the wait
    const site = abortTrace.begin();
    const close = abortTrace.open(site);

    return new Promise((resolve, reject) => {
        // settle with whichever comes first, removing the abort listener once the promise settles
        const abort = () => {
            close();
            abortTrace.end(signal.reason, site);
            reject(refuse());
        };
        promise.then(
            (value) => {
                close();
                signal.removeEventListener("abort", abort);
                resolve(value);
            },
            (error: unknown) => {
                close();
                signal.removeEventListener("abort", abort);
                reject(error);
            },
        );

        // reject at once for an aborted signal, else once it aborts
        if (signal.aborted) {
            abort();
        } else {
            signal.addEventListener("abort", abort, { once: true });
        }
    });
}

/** Run an action once a wait ends, unless its signal aborts first. */
export async function runAfter(
    waiting: Promise<void>,
    signal: AbortSignal,
    action: () => void | Promise<void>,
): Promise<void> {
    // end quietly with the signal's own abort
    await waiting.catch((error: unknown) => {
        if (!signal.aborted) {
            throw error;
        }
    });
    if (!signal.aborted) {
        await action();
    }
}

/** Let the event loop run its waiting tasks before going on, like the web's `scheduler.yield`. */
export function yieldToEventLoop(): Promise<void> {
    // run after the waiting I/O callbacks on a server runtime
    if (SET_IMMEDIATE !== undefined) {
        return new Promise((resolve) => {
            SET_IMMEDIATE(resolve);
        });
    }

    // run after the queued tasks in a browser, with the web's own yield that a faked clock leaves running
    return (
        webYield() ??
        new Promise((resolve) => {
            setTimeout(resolve, 0);
        })
    );
}

/** Yield with the web's `scheduler.yield`, absent where the runtime has none. */
function webYield(): Promise<void> | undefined {
    const scope: object = globalThis;
    const web: unknown = "scheduler" in scope ? scope.scheduler : undefined;

    return typeof web === "object" && web !== null && "yield" in web && isYield(web.yield)
        ? web.yield()
        : undefined;
}

/** Report whether a value yields to the event loop. */
function isYield(value: unknown): value is () => Promise<void> {
    return typeof value === "function";
}

/** Read the runtime's `setImmediate`, absent in browsers. */
function loadSetImmediate(): ((callback: () => void) => unknown) | undefined {
    const scope: object = globalThis;

    return "setImmediate" in scope && isCallback(scope.setImmediate)
        ? scope.setImmediate
        : undefined;
}

/** Report whether a value schedules a callback. */
function isCallback(value: unknown): value is (callback: () => void) => unknown {
    return typeof value === "function";
}

/** Wait until a clock shows a time, also where the machine sleeps, as its timers stop meanwhile. */
export async function waitUntil(
    clock: Pick<Clock, "now" | "sleep">,
    time: number,
    signal: AbortSignal,
): Promise<void> {
    // read the clock again after each part of the wait
    for (let rest = time - clock.now(); rest > 0; rest = time - clock.now()) {
        await clock.sleep(Math.min(rest, LONGEST_LATENESS), signal);
    }
}
