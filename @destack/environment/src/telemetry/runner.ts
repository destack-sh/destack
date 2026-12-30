import type { Level } from "./level.ts";
import {
    type Attributes,
    type Histogram,
    type Link,
    type Meter,
    type MeterProvider,
    ROOT_CONTEXT,
    type Span,
    SpanKind,
    SpanStatusCode,
    trace,
    type Tracer,
} from "@opentelemetry/api";
import { CallErrorCode, Failure } from "@destack/error";
import { Clock } from "../clock/clock.ts";
import { recordSpanException } from "./exception.ts";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { SpanPath } from "./span.ts";
import type { Telemetry } from "./telemetry.ts";

/** The instrumentation scope of the environment's boundary spans and durations: this package. */
export const ENVIRONMENT_SCOPE = "@destack/environment";

/** The bucket boundaries of a duration in seconds: from 100 µs, as statements take, to 10 s. */
export const DURATION_BUCKETS = [
    0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

/** The OpenTelemetry span kind of each end of a call. */
const SPAN_KINDS = { client: SpanKind.CLIENT, server: SpanKind.SERVER } as const;

/** The milliseconds in a second, as OpenTelemetry records durations in seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The attribute listing a leveled span's totals, which local logs leave out of its line. */
export const SPAN_TOTALS_ATTRIBUTE = "destack.span.totals";

/** The attribute marking a span that started with no other span running. */
export const SPAN_OUTERMOST_ATTRIBUTE = "destack.span.outermost";

/** The attribute with a span's real seconds, on a span timed by another clock than the host's. */
export const SPAN_ELAPSED_ATTRIBUTE = "destack.span.elapsed";

/** The attribute with a failed span's domain reason when distinct from its HTTP code. */
export const SPAN_REASON_ATTRIBUTE = "destack.error.reason";

/** The attribute with a non-fault failure's message when span status stays unset. */
export const SPAN_MESSAGE_ATTRIBUTE = "destack.error.message";

/** The attribute with the message of a failed span's cause, which a wrapping refusal hides. */
export const SPAN_CAUSE_ATTRIBUTE = "destack.error.cause";

/** The attribute of a span that lasts until its owner stops it. */
export const SPAN_LASTING_ATTRIBUTE = "destack.span.lasting";

/** The attribute marking a span's level, which local logs print at info and above. */
export const SPAN_LEVEL_ATTRIBUTE = "destack.span.level";

/** The nanoseconds in a second, as span times count seconds and nanoseconds. */
const NANOSECONDS_PER_SECOND = 1_000_000_000;

/** How a span runs: its kind, and the duration it records. */
export interface SpanOptions {
    /** The span's kind: the client or server end of a call, internal when absent. */
    readonly kind?: "client" | "server";
    /** The duration's name and bounded attributes, `<span>.duration` by default, false for none. */
    readonly duration?: SpanDuration | false;
    /** The spans that caused this one apart from its parent, such as the commits waking a pass. */
    readonly links?: readonly Link[];
    /** The span's level: info for a lifecycle phase a process prints, debug by default. */
    readonly level?: Level;
    /** Whether a streamed result opens in a span of its own, its later steps in no span. */
    readonly isDetached?: boolean;
    /** Whether the work lasts until its owner stops it. */
    readonly isLasting?: boolean;
    /** Read a failure the caller expects as the span's attributes, absent for a real failure. */
    readonly expected?: (error: unknown) => Attributes | undefined;
    /** The abort of the work by its owner, which ends a failing span as cancelled once aborted. */
    readonly signal?: AbortSignal;
}

/** The attributes of a metric: bounded values, so ours take no number, such as a position. */
export interface MetricAttributes {
    /** An attribute of ours. */
    readonly [name: `destack.${string}`]: string | boolean | undefined;
    /** An attribute of OpenTelemetry's conventions, such as an HTTP status. */
    readonly [name: string]: string | boolean | number | undefined;
}

/** The duration a span records: its metric's name and its bounded attributes, never identifiers. */
export interface SpanDuration {
    /** The metric's name, such as `rpc.server.call.duration`, else `<span>.duration`. */
    readonly name?: string;
    /** The bounded attributes, or a function reading them once the work ends, none by default. */
    readonly attributes?: MetricAttributes | (() => MetricAttributes);
}

/** Run work in a child span named by a literal name, or read the active span to add attributes. */
export interface SpanRunner {
    /** Run work in a child span of the active one, recording its failure and its seconds. */
    <Result>(
        name: string,
        attributes: Attributes,
        run: (span: Span) => Result | Promise<Result>,
        options?: SpanOptions,
    ): Promise<Result>;
    /** Read the active span, such as the call the platform traces. */
    readonly current: () => Span | undefined;
    /** Record work timed apart from a span. */
    readonly record: (
        name: string,
        attributes: Attributes,
        times: { readonly start: number; readonly end: number; readonly elapsed: number },
    ) => void;
    /** Time work apart from any span, recording its seconds and failure, and handing them over. */
    readonly measure: <Result>(
        name: string,
        attributes: MetricAttributes,
        run: () => Promise<Result>,
        measured?: (seconds: number) => void,
    ) => Promise<Result>;
}

/** The runners of spans: the one way work runs in a span, its duration and its totals. */
export const SpanRunner = {
    /** Run work in child spans of a tracer, each active in the telemetry's context flow. */
    of(
        tracer: Tracer,
        meter: Pick<Meter, "createHistogram">,
        telemetry: Pick<Telemetry, "context" | "clock" | "monotonic">,
    ): SpanRunner {
        // declare each span's duration once, on its first record
        const { context, clock, monotonic } = telemetry;
        const declared = new Map<string, Histogram>();
        const durations = (name: string): Histogram => {
            let histogram = declared.get(name);
            if (histogram === undefined) {
                histogram = meter.createHistogram(name, {
                    unit: "s",
                    advice: { explicitBucketBoundaries: DURATION_BUCKETS },
                });
                declared.set(name, histogram);
            }

            return histogram;
        };

        // run the work in a child span on the clock, ending it with the work or with the stream it answers
        const run = async <Result>(
            name: string,
            attributes: Attributes,
            work: (span: Span) => Result | Promise<Result>,
            how: SpanOptions = {},
        ): Promise<Result> => {
            // start the span below the active one, skipping span path work when nothing records
            const parent = context.active();
            const kind = how.kind === undefined ? SpanKind.INTERNAL : SPAN_KINDS[how.kind];
            const isOutermost = !SpanPath.isActive(parent);
            const startTime = stamp(clock);
            const leveled =
                how.level === undefined
                    ? attributes
                    : { ...attributes, [SPAN_LEVEL_ATTRIBUTE]: how.level };
            const span = tracer.startSpan(
                name,
                how.links === undefined
                    ? { attributes: leveled, kind, startTime }
                    : { attributes: leveled, kind, startTime, links: [...how.links] },
                parent,
            );
            const isRecording = span.isRecording();
            if (how.isLasting === true) {
                span.setAttribute(SPAN_LASTING_ATTRIBUTE, true);
            }

            // skip span path and timing entirely when neither this span nor any parent records and no duration is wanted
            if (!isRecording && isOutermost && how.duration === false) {
                return await work(span);
            }

            // enter the span path only when this span or an enclosing span records
            const entered =
                isRecording || !isOutermost
                    ? SpanPath.enter(trace.setSpan(parent, span), name, attributes)
                    : parent;
            const started = monotonic.now();
            let isLasting = how.isLasting === true;
            let isEnded = false;

            // end once, writing the totals and recording the duration
            const end = (failure?: unknown) => {
                if (isEnded) {
                    return;
                }
                isEnded = true;
                let errorCode: string | undefined;
                if (failure !== undefined) {
                    // fail a span by its own faults: a refusal is its caller's unless a server refused this client,
                    //  a cancellation its owner's, a failure that states a wait is a retry's,
                    //  and a lost peer ends a lasting call
                    const read = Failure.of(failure);
                    const { code, reason, message } = read;
                    errorCode = code;
                    if (isRecording) {
                        const isCancelled =
                            Failure.condition(read) === "CANCELLED" || how.signal?.aborted === true;
                        const isRefused = kind !== SpanKind.CLIENT && !CallErrorCode.isFault(code);
                        const isWaiting = read.retryAfter !== undefined;
                        const isOutage = kind === SpanKind.CLIENT && Failure.isOutage(read);
                        const isLost = isOutage && isLasting;
                        const isFault = !isCancelled && !isRefused && !isWaiting && !isLost;

                        // record the exception, except a client's lost peer
                        if (!isOutage) {
                            recordSpanException(span, failure);
                        }

                        // write the status of a fault, else the message
                        if (isFault) {
                            span.setStatus({ code: SpanStatusCode.ERROR, message });
                        } else if (message !== "") {
                            span.setAttribute(SPAN_MESSAGE_ATTRIBUTE, message);
                        }

                        // write the reason no exception describes
                        if ((isOutage || !isFault) && reason !== code) {
                            span.setAttribute(SPAN_REASON_ATTRIBUTE, reason);
                        }

                        // record the cause a wrapping refusal keeps behind its message, on the span alone
                        const cause = failure instanceof Error ? failure.cause : undefined;
                        if (cause !== undefined) {
                            span.setAttribute(SPAN_CAUSE_ATTRIBUTE, Failure.of(cause).message);
                        }
                    }
                }
                const seconds = (monotonic.now() - started) / MILLISECONDS_PER_SECOND;
                if (isRecording) {
                    const totals = SpanPath.hasTotals(entered)
                        ? SpanPath.totals(entered)
                        : undefined;
                    SpanPath.end(entered);
                    if (totals !== undefined) {
                        span.setAttributes(totals);
                    }
                    if (errorCode !== undefined) {
                        span.setAttribute("error.type", errorCode);
                    }
                    if (how.level !== undefined) {
                        span.setAttribute(
                            SPAN_TOTALS_ATTRIBUTE,
                            totals === undefined ? [] : Object.keys(totals),
                        );
                    }
                    if (isOutermost) {
                        span.setAttribute(SPAN_OUTERMOST_ATTRIBUTE, true);
                    }
                    if (clock !== Clock.system) {
                        span.setAttribute(SPAN_ELAPSED_ATTRIBUTE, seconds);
                    }
                    span.end(stamp(clock));
                } else if (!isOutermost) {
                    SpanPath.end(entered);
                }
                if (how.duration !== false) {
                    const bounded = how.duration?.attributes;
                    const recorded =
                        bounded === undefined
                            ? undefined
                            : typeof bounded === "function"
                              ? bounded()
                              : bounded;
                    const metricAttributes =
                        errorCode === undefined
                            ? recorded
                            : { ...recorded, "error.type": errorCode };
                    durations(how.duration?.name ?? `${name}.duration`).record(
                        seconds,
                        metricAttributes,
                    );
                }
            };

            // run the work, following a stream it answers until the stream ends
            try {
                const result = await context.with(entered, () => work(span));
                if (isAsyncIterable(result)) {
                    // mark the span as lasting
                    isLasting = true;
                    span.setAttribute(SPAN_LASTING_ATTRIBUTE, true);

                    // step a stream in its span
                    if (how.isDetached !== true) {
                        return follow(result, (step) => context.with(entered, step), end);
                    }

                    // open a detached stream in a child span with totals of its own, then step it in no span
                    let isOpened = false;
                    const opening = trace.setSpan(ROOT_CONTEXT, span);
                    const opened = (step: Step): ReturnType<Step> => {
                        const isOpening = !isOpened;
                        isOpened = true;

                        return isOpening
                            ? context.with(opening, () =>
                                  run(`${name}.open`, attributes, step, { duration: false }),
                              )
                            : context.with(ROOT_CONTEXT, step);
                    };

                    return follow(result, opened, end);
                }
                end();

                return result;
            } catch (error) {
                // end on an expected failure as an outcome, else as the span's failure
                const expected = how.expected?.(error);
                if (expected !== undefined) {
                    span.setAttributes(expected);
                    end();
                } else {
                    end(error);
                }
                throw error;
            }
        };

        // time work apart from a span on the host, noting the failure it ends in by its call error code
        const measure = async <Result>(
            name: string,
            attributes: Attributes,
            work: () => Promise<Result>,
            measured?: (seconds: number) => void,
        ): Promise<Result> => {
            const started = monotonic.now();
            let failure: unknown;
            try {
                return await work();
            } catch (error) {
                failure = error;
                throw error;
            } finally {
                const seconds = (monotonic.now() - started) / MILLISECONDS_PER_SECOND;
                durations(name).record(
                    seconds,
                    failure === undefined
                        ? attributes
                        : { ...attributes, "error.type": Failure.of(failure).code },
                );
                measured?.(seconds);
            }
        };

        // record work timed apart from a span
        const record = (
            name: string,
            attributes: Attributes,
            times: { readonly start: number; readonly end: number; readonly elapsed: number },
        ): void => {
            // add the host's seconds on a simulated clock
            const seconds = times.elapsed / MILLISECONDS_PER_SECOND;
            const elapsed = clock === Clock.system ? {} : { [SPAN_ELAPSED_ATTRIBUTE]: seconds };

            // span the work over its start and end
            const span = tracer.startSpan(
                name,
                { attributes: { ...attributes, ...elapsed }, startTime: times.start },
                context.active(),
            );
            span.end(times.end);
        };

        return Object.assign(run, {
            current: () => trace.getSpan(context.active()),
            measure,
            record,
        });
    },
};

/** Record an ended span's `<span>.duration` on its scope's meter, as the runner's spans do. */
export function recordSpanDuration(meters: MeterProvider, span: ReadableSpan): void {
    // read its seconds and its failure
    const [seconds, nanoseconds] = span.duration;
    const failure = span.attributes["error.type"];
    const failed = typeof failure === "string" ? { "error.type": failure } : {};

    // record it on the meter of the scope that emitted it
    const { name, version } = span.instrumentationScope;
    meters
        .getMeter(name, version)
        .createHistogram(`${span.name}.duration`, {
            unit: "s",
            advice: { explicitBucketBoundaries: DURATION_BUCKETS },
        })
        .record(seconds + nanoseconds / NANOSECONDS_PER_SECOND, failed);
}

/** One step of a stream's iterator. */
type Step = () => Promise<IteratorResult<unknown>>;

/** Pass a stream through in its span, ending the span once it ends, fails or closes early. */
function follow<Stream extends AsyncIterable<unknown>>(
    stream: Stream,
    inSpan: (step: Step) => ReturnType<Step>,
    end: (failure?: unknown) => void,
): Stream {
    // step the stream's iterator in the span, ending it at the stream's end, failure or early close
    const closed = Failure.error(
        Failure.http("CLIENT_CLOSED_REQUEST", "the reader closed the stream"),
    );
    let iterator: AsyncIterator<unknown> | undefined;
    const source = () => (iterator ??= stream[Symbol.asyncIterator]());
    const step = async (next: () => Promise<IteratorResult<unknown>>) => {
        try {
            const result = await inSpan(next);
            if (result.done === true) {
                end();
            }

            return result;
        } catch (error) {
            // end the span with the stream's failure
            end(error);
            throw error;
        }
    };
    const steps = {
        next: (...values: [] | [unknown]) => step(() => source().next(...values)),
        throw: (error?: unknown) => step(() => source().throw?.(error) ?? Promise.reject(error)),
        return: async (value?: unknown) => {
            // close the stream early, as a reader closing it before its end
            try {
                return await inSpan(
                    () => source().return?.(value) ?? Promise.resolve({ done: true, value }),
                );
            } finally {
                end(closed);
            }
        },
    };

    // answer the stream itself, its iterator and its steps in the span
    return new Proxy(stream, {
        get(target, key, receiver: Stream) {
            if (key === Symbol.asyncIterator) {
                return () => receiver;
            } else if (key === "next" || key === "throw" || key === "return") {
                return steps[key];
            }

            return Reflect.get(target, key, receiver);
        },
    });
}

/** Report whether a value is a stream. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return value !== null && typeof value === "object" && Symbol.asyncIterator in value;
}

/** Stamp a span on a clock, the system clock at the high-resolution timer's precision. */
function stamp(clock: Pick<Clock, "now">): number {
    return clock === Clock.system ? performance.timeOrigin + performance.now() : clock.now();
}
