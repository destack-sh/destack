import {
    type Context,
    type HrTime,
    type MeterProvider,
    SeverityNumber,
    SpanStatusCode,
    trace,
    TraceFlags,
} from "@opentelemetry/api";
import type { LogRecordProcessor, ReadWriteLogRecord } from "@opentelemetry/sdk-logs";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";
import { hrTimeToMilliseconds } from "@opentelemetry/core";
import { SPAN_LASTING_ATTRIBUTE } from "@destack/environment";
import { ACTION_EVENT, VISIT_EVENT } from "../scope/analytics.ts";
import { TelemetryMeter } from "../scope/scope.ts";
import { SESSION_EVENTS } from "../session/session.ts";

/** How long a span runs before its local trace counts as slow: a second. */
const SLOW_MILLISECONDS = 1000;

/** The most running local traces that the sampler follows at once. */
const RUNNING_TRACES = 1000;

/** The most spans or log records one unsampled trace buffers. */
const BUFFERED_SIGNALS = 1000;

/** The records counted one by one, which pass whether or not their trace is sampled. */
const COUNTED_EVENTS: ReadonlySet<string | undefined> = new Set([
    VISIT_EVENT,
    ACTION_EVENT,
    SESSION_EVENTS.end,
]);

/** Declare the tail sampler's counters on a meter. */
function counters(metric: TelemetryMeter) {
    return {
        evicted: metric.counter("destack.telemetry.tail.evicted", {
            unit: "{trace}",
            description: "Traces dropped because too many ran at once.",
            attributes: {},
        }),
        dropped: metric.counter("destack.telemetry.tail.dropped", {
            unit: "{signal}",
            description:
                "Spans and log records of undecided traces dropped beyond each trace's bound.",
            attributes: { "destack.telemetry.signal": ["span", "log"] },
        }),
    };
}

/** One unsampled trace in this process, followed while any of its spans runs. */
interface LocalTrace {
    /** Its running spans by their ids. */
    readonly running: Map<string, ReadableSpan>;
    /** Whether it is sampled, once it failed or ran slow. */
    isSampled: boolean;
    /** The ended spans to pass on once it is sampled. */
    spans: ReadableSpan[];
    /** The informational and debug log records to pass on once it is sampled. */
    logs: ReadWriteLogRecord[];
}

/** Samples the local traces that fail or run slow, and drops the rest once they end. */
export class TailSampler {
    /** The processor of the sampled spans. */
    readonly #spans: SpanProcessor;
    /** The processor of the sampled log records. */
    readonly #logs: LogRecordProcessor;
    /** How long a span runs before its local trace is sampled, in milliseconds. */
    readonly #slowMilliseconds: number;
    /** The local traces with a running span, oldest first. */
    readonly #traces = new Map<string, LocalTrace>();
    /** The counters of dropped traces and signals, on the telemetry package's meter. */
    readonly #counters: ReturnType<typeof counters>;

    /** The span processor: sampled spans pass, unsampled ones wait for their trace's decision. */
    readonly spans: SpanProcessor = {
        onStart: (span: Span, context: Context) => this.#start(span, context),
        onEnd: (span: ReadableSpan) => this.#end(span),
        forceFlush: () => this.#spans.forceFlush(),
        shutdown: () => this.#spans.shutdown(),
    };

    /** The log record processor. */
    readonly logs: LogRecordProcessor = {
        onEmit: (record: ReadWriteLogRecord, context?: Context) => this.#emit(record, context),
        forceFlush: () => this.#logs.forceFlush(),
        shutdown: () => this.#logs.shutdown(),
    };

    /** Pass sampled spans and log records to downstream processors. */
    constructor(
        spans: SpanProcessor,
        logs: LogRecordProcessor,
        meters: MeterProvider,
        slowMilliseconds = SLOW_MILLISECONDS,
    ) {
        // store the processors and the threshold
        this.#spans = spans;
        this.#logs = logs;
        this.#slowMilliseconds = slowMilliseconds;

        // count on the telemetry package's own meter
        const { name, version } = import.meta.destack.package;
        this.#counters = counters(new TelemetryMeter(meters.getMeter(name, version)));
    }

    /** Pass a sampled span on, else follow its trace from its first running span. */
    #start(span: Span, context: Context): void {
        // pass sampled spans
        const { traceId, spanId, traceFlags } = span.spanContext();
        const traced = this.#traces.get(traceId);
        if ((traceFlags & TraceFlags.SAMPLED) !== 0) {
            this.#spans.onStart(span, context);
        }
        // add another span of a running trace
        else if (traced !== undefined) {
            traced.running.set(spanId, span);
        }
        // follow a trace from its first span
        else {
            const running = new Map([[spanId, span]]);
            const started = { running, isSampled: false, spans: [], logs: [] };
            this.#traces.set(traceId, started);
            this.#evict();
        }
    }

    /** Pass a sampled span on, else decide its trace. */
    #end(span: ReadableSpan): void {
        // pass sampled spans
        const { traceId, spanId, traceFlags } = span.spanContext();
        const traced = this.#traces.get(traceId);
        if ((traceFlags & TraceFlags.SAMPLED) !== 0) {
            this.#spans.onEnd(span);
        }
        // decide by a running trace's span, forgetting the trace with its last one
        else if (traced !== undefined) {
            this.#sample(traced, span.endTime, span.status.code === SpanStatusCode.ERROR);

            // pass on a sampled trace's span
            if (traced.isSampled) {
                this.#spans.onEnd(sampled(span));
            }
            // buffer an undecided trace's span
            else {
                this.#buffer(traced.spans, span, "span");
            }

            // forget it once nothing of it runs
            traced.running.delete(spanId);
            if (traced.running.size === 0) {
                this.#traces.delete(traceId);
            }
        }
    }

    /** Pass on warnings, counted events, and records outside running traces or of sampled ones. */
    #emit(record: ReadWriteLogRecord, context?: Context): void {
        // find the record's trace
        const span =
            record.spanContext ??
            (context === undefined ? undefined : trace.getSpanContext(context));
        const isWarning =
            (record.severityNumber ?? SeverityNumber.UNSPECIFIED) >= SeverityNumber.WARN;
        const traced = span === undefined ? undefined : this.#traces.get(span.traceId);
        // pass warnings, counted events, records outside any trace and of sampled traces
        if (
            isWarning ||
            COUNTED_EVENTS.has(record.eventName) ||
            span === undefined ||
            (span.traceFlags & TraceFlags.SAMPLED) !== 0 ||
            traced?.isSampled === true
        ) {
            this.#logs.onEmit(record, context);
        }
        // buffer a running trace's record, sampling the trace once it runs slow
        else if (traced !== undefined) {
            this.#buffer(traced.logs, record, "log");
            this.#sample(traced, record.hrTime, false);
        }
    }

    /** Buffer a signal of an undecided trace within its bound, counting one beyond it. */
    #buffer<Signal>(buffered: Signal[], signal: Signal, kind: "span" | "log"): void {
        if (buffered.length < BUFFERED_SIGNALS) {
            buffered.push(signal);
        } else {
            this.#counters.dropped.add(1, { "destack.telemetry.signal": kind });
        }
    }

    /** Sample a trace that failed or runs slow, passing on what it buffered. */
    #sample(traced: LocalTrace, now: HrTime, isFailed: boolean): void {
        // leave a sampled trace, and a quiet one that is still quick
        if (traced.isSampled || !(isFailed || this.#isSlow(traced, now))) {
            return;
        }

        // pass on its spans, then its log records
        traced.isSampled = true;
        for (const span of traced.spans) {
            this.#spans.onEnd(sampled(span));
        }
        for (const record of traced.logs) {
            this.#logs.onEmit(record);
        }

        // release them
        traced.spans = [];
        traced.logs = [];
    }

    /** Report whether a span of a trace runs slow, leaving out those that last until stopped. */
    #isSlow(traced: LocalTrace, now: HrTime): boolean {
        const slowSince = hrTimeToMilliseconds(now) - this.#slowMilliseconds;

        return [...traced.running.values()].some(
            (span) =>
                span.attributes[SPAN_LASTING_ATTRIBUTE] !== true &&
                hrTimeToMilliseconds(span.startTime) <= slowSince,
        );
    }

    /** Drop the oldest traces beyond the bound, counting each. */
    #evict(): void {
        for (const traceId of this.#traces.keys()) {
            if (this.#traces.size <= RUNNING_TRACES) {
                break;
            }
            this.#traces.delete(traceId);
            this.#counters.evicted.add(1);
        }
    }
}

/** View an ended span as sampled, so downstream processors export it. */
function sampled(span: ReadableSpan): ReadableSpan {
    // mark the context sampled
    const context = {
        ...span.spanContext(),
        traceFlags: span.spanContext().traceFlags | TraceFlags.SAMPLED,
    };

    // copy every readable field, keeping the parent only when the span has one
    const parent = span.parentSpanContext;
    const view: ReadableSpan = {
        name: span.name,
        kind: span.kind,
        spanContext: () => context,
        ...(parent === undefined ? {} : { parentSpanContext: parent }),
        startTime: span.startTime,
        endTime: span.endTime,
        status: span.status,
        attributes: span.attributes,
        links: span.links,
        events: span.events,
        duration: span.duration,
        ended: span.ended,
        resource: span.resource,
        instrumentationScope: span.instrumentationScope,
        droppedAttributesCount: span.droppedAttributesCount,
        droppedEventsCount: span.droppedEventsCount,
        droppedLinksCount: span.droppedLinksCount,
    };

    return view;
}
