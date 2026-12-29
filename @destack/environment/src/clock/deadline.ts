import { type Context, createContextKey } from "@opentelemetry/api";
import type { Clock } from "./clock.ts";

/** The header with a call's timeout in milliseconds, as Connect's Connect-Timeout-Ms. */
export const TIMEOUT_HEADER = "Destack-Timeout-Ms";

/** The longest timeout of a request, in milliseconds: 30 s, as Heroku's router allows. */
export const REQUEST_TIMEOUT_MILLISECONDS = 30_000;

/**
 * The share of the time left that a server gets, the rest bringing its answer back.
 *
 * Of 30 s it leaves 3 s for the way back, and after four servers in a row 19 s to work.
 */
const SERVER_SHARE = 0.9;

/** The context key of a deadline, as gRPC keeps one in its context. */
const DEADLINE_KEY = createContextKey("destack.deadline");

/** A time work must finish by, and the signal that aborts then or on a cancel. */
export class Deadline {
    /** The time it passes, in UTC epoch milliseconds of its clock. */
    readonly at: number;
    /** The signal that aborts once the time passes or the work is cancelled. */
    readonly signal: AbortSignal;
    /** The clock it passes on. */
    readonly #clock: Pick<Clock, "now">;

    /** Create a deadline. */
    constructor(at: number, signal: AbortSignal, clock: Pick<Clock, "now">) {
        this.at = at;
        this.signal = signal;
        this.#clock = clock;
    }

    /** Read the deadline in a context, if any. */
    static get(context: Context): Deadline | undefined {
        const value = context.getValue(DEADLINE_KEY);

        return value instanceof Deadline ? value : undefined;
    }

    /** Read the deadline in a context, or start one a request timeout from now. */
    static request(context: Context, clock: Clock): Deadline {
        return Deadline.get(context) ?? Deadline.after(REQUEST_TIMEOUT_MILLISECONDS, clock);
    }

    /** Set the deadline in a context, as OpenTelemetry sets a span. */
    static set(context: Context, deadline: Deadline): Context {
        return context.setValue(DEADLINE_KEY, deadline);
    }

    /** Clear the deadline in a context, for work that waits for a person. */
    static clear(context: Context): Context {
        return context.deleteValue(DEADLINE_KEY);
    }

    /** Read the timeout in headers, up to ten digits as in Connect. */
    static read(headers: Headers): number | undefined {
        const value = headers.get(TIMEOUT_HEADER) ?? "";

        return /^\d{1,10}$/u.test(value) ? Number(value) : undefined;
    }

    /** Report whether a signal aborted because its deadline passed. */
    static isPassed(signal: AbortSignal): boolean {
        return (
            signal.aborted &&
            signal.reason instanceof DOMException &&
            signal.reason.name === "TimeoutError"
        );
    }

    /** Start a deadline some milliseconds from now, also aborting on a cancel. */
    static after(milliseconds: number, clock: Clock, cancel?: AbortSignal): Deadline {
        const timeout = clock.timeout(milliseconds);
        const signal = cancel === undefined ? timeout : AbortSignal.any([cancel, timeout]);

        return new Deadline(clock.now() + milliseconds, signal, clock);
    }

    /** Derive a deadline some milliseconds from now, never later than this one. */
    within(milliseconds: number, clock: Clock): Deadline {
        // keep this deadline when it passes first
        if (this.at <= clock.now() + milliseconds) {
            return this;
        }

        return Deadline.after(milliseconds, clock, this.signal);
    }

    /** Wait for work, failing with a timeout once the deadline passes. */
    async race<Value>(work: Promise<Value>, message: string): Promise<Value> {
        // fail on abort with a timeout, else with the cancel's reason
        const { promise: aborted, reject } = Promise.withResolvers<never>();
        const abort = () => {
            reject(
                Deadline.isPassed(this.signal)
                    ? new DOMException(message, "TimeoutError")
                    : this.signal.reason,
            );
        };
        if (this.signal.aborted) {
            abort();
        } else {
            this.signal.addEventListener("abort", abort, { once: true });
        }

        // wait for the work or the abort, then stop listening
        try {
            return await Promise.race([work, aborted]);
        } finally {
            this.signal.removeEventListener("abort", abort);
        }
    }

    /** Read the milliseconds left, zero once it passed. */
    remaining(): number {
        return Math.max(0, this.at - this.#clock.now());
    }

    /** Write a server's share of the milliseconds left into headers. */
    write(headers: Headers): void {
        headers.set(TIMEOUT_HEADER, String(Math.floor(this.remaining() * SERVER_SHARE)));
    }
}
