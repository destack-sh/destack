import { abortTrace } from "./trace.ts";
/** The runtime's `setImmediate` on Bun, Node and workerd, absent in browsers. */
const SET_IMMEDIATE = loadSetImmediate();

/** Wait until the signal aborts, resolving at once for an aborted signal. */
export function waitAborted(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        // resolve at once for an aborted signal
        if (signal.aborted) {
            resolve();
        }
        // resolve once it aborts
        else {
            signal.addEventListener("abort", () => resolve(), { once: true });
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
