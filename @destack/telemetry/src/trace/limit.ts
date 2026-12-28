import type { Context } from "@opentelemetry/api";
import type { Clock } from "@destack/environment";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";

/** The span of time a limit counts in. */
const MINUTE_MILLISECONDS = 60_000;

/** How many spans a limiter passes on in a minute. */
export interface SpanLimit {
    /** The most spans of one trace, beside the root of its local part. */
    readonly trace: number;
    /** The most spans of all traces. */
    readonly minute: number;
}

/** Passes on ended spans up to a limit per trace and minute, and drops the rest. */
export class SpanLimiter implements SpanProcessor {
    /** The processor of the spans within the limit. */
    readonly #spans: SpanProcessor;
    /** The limit. */
    readonly #limit: SpanLimit;
    /** The clock the minutes count on. */
    readonly #clock: Pick<Clock, "now">;
    /** Report the first span dropped in a minute. */
    readonly #report: (limit: keyof SpanLimit) => void;
    /** The minute counted, since the Unix epoch. */
    #minute = 0;
    /** The spans passed on in the minute. */
    #count = 0;
    /** The spans passed on in the minute by trace. */
    readonly #traces = new Map<string, number>();
    /** Whether the minute dropped a span. */
    #isReached = false;

    /** Limit the spans a processor takes, reporting once in each minute that drops some. */
    constructor(
        spans: SpanProcessor,
        limit: SpanLimit,
        clock: Pick<Clock, "now">,
        report: (limit: keyof SpanLimit) => void,
    ) {
        // set the processor, the limit, the clock and the report
        this.#spans = spans;
        this.#limit = limit;
        this.#clock = clock;
        this.#report = report;
    }

    /** Pass on a started span. */
    onStart(span: Span, context: Context): void {
        this.#spans.onStart(span, context);
    }

    /** Pass on an ended span within the limit. */
    onEnd(span: ReadableSpan): void {
        // count each minute anew
        const minute = Math.floor(this.#clock.now() / MINUTE_MILLISECONDS);
        if (minute !== this.#minute) {
            this.#minute = minute;
            this.#count = 0;
            this.#traces.clear();
            this.#isReached = false;
        }

        // keep the local root past the limit of its trace
        const { traceId } = span.spanContext();
        const traced = this.#traces.get(traceId) ?? 0;
        const parent = span.parentSpanContext;
        const isRoot = parent === undefined || parent.isRemote === true;
        if (this.#count >= this.#limit.minute) {
            this.#drop("minute");
        } else if (traced >= this.#limit.trace && !isRoot) {
            this.#drop("trace");
        } else {
            this.#count += 1;
            this.#traces.set(traceId, traced + 1);
            this.#spans.onEnd(span);
        }
    }

    /** Export the spans passed on. */
    forceFlush(): Promise<void> {
        return this.#spans.forceFlush();
    }

    /** Export the spans passed on and stop. */
    shutdown(): Promise<void> {
        return this.#spans.shutdown();
    }

    /** Drop a span, reporting the first of the minute. */
    #drop(limit: keyof SpanLimit): void {
        if (!this.#isReached) {
            this.#isReached = true;
            this.#report(limit);
        }
    }
}
