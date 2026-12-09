import { yieldToEventLoop } from "../clock/wait.ts";

/** How long real work may run without the world moving: short by default, long for slow work. */
export interface RunOptions {
    /** Whether the work may run as long as a compile or a remote request, not a file read. */
    readonly isLong?: boolean;
}

/** How real work completes: in begin order, unless it waits on later world work. */
export interface WaitOptions {
    /** Whether the work completes in begin order, false when it may wait on later work. */
    readonly isOrdered?: boolean;
}

/** How a world schedules work: real operations, short or long, and its own tasks. */
export interface Scheduler {
    /** Let the host's event loop run its waiting tasks once, as the web's `scheduler.yield()`. */
    readonly yield: () => Promise<void>;
    /** Run real work as one operation, completed in the order operations began. */
    readonly run: <Value>(start: () => Promise<Value>, options?: RunOptions) => Promise<Value>;
    /** Wait for real work outside the world, completing it as a long operation at idle. */
    readonly waitUntil: <Value>(settled: Promise<Value>, options?: WaitOptions) => Promise<Value>;
    /** Run the world's own work, counted in flight until it settles. */
    readonly task: <Value>(start: () => Promise<Value>) => Promise<Value>;
    /** Note world work queued behind other world work until it settles, for a stall to list. */
    readonly block: (settled: Promise<unknown>, describe: () => BlockAttributes) => void;
}

/** What blocked world work waits for, as a stalled world lists it. */
export type BlockAttributes = Readonly<Record<string, string | number>>;

/** Schedulers. */
export const Scheduler: { readonly system: Scheduler } = {
    /** The system's scheduler, ordering and counting nothing. */
    system: {
        yield: yieldToEventLoop,
        run: (start) => start(),
        waitUntil: (settled) => settled,
        task: (start) => start(),
        block: () => {},
    },
};
