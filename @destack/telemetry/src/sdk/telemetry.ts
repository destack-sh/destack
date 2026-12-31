import {
    type Attributes,
    type ContextManager,
    type Counter,
    createNoopMeter,
    diag,
    DiagLogLevel,
    type Logger,
    type MeterProvider,
    ROOT_CONTEXT,
    SeverityNumber,
    type TextMapPropagator,
    ValueType,
} from "@opentelemetry/api";
import {
    isTracingSuppressed,
    loggingErrorHandler,
    setGlobalErrorHandler,
    suppressTracing,
} from "@opentelemetry/core";
import { type Resource, resourceFromAttributes } from "@opentelemetry/resources";
import {
    type LogRecordProcessor,
    LoggerProvider,
    type LoggerProviderOptions,
} from "@opentelemetry/sdk-logs";
import {
    type ReadableSpan,
    type SpanProcessor,
    TracerProvider,
    type TracerProviderOptions,
} from "@opentelemetry/sdk-trace";
import {
    recordSpanDuration,
    Clock,
    type Environment,
    type Level,
    TraceIdGenerator,
    W3C_PROPAGATOR,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { emitException, exceptionAttributes } from "../scope/index.ts";
import { OtlpSignal } from "../otlp/index.ts";
import {
    SESSION_EVENTS,
    SESSION_STATUS_ATTRIBUTE,
    type Session,
    SessionProcessor,
} from "../session/index.ts";

/** The event name of the log record of an SDK warning. */
const WARNED_EVENT = "destack.telemetry.warned";

/** The attribute of an SDK warning's message. */
const WARNING_MESSAGE_ATTRIBUTE = "destack.telemetry.message";

/** The attribute of an SDK warning's details, each as a string. */
const WARNING_DETAILS_ATTRIBUTE = "destack.telemetry.details";

/** A realm's meter provider: an exporting one on a server, and none in a browser. */
export interface TelemetryMeterProvider extends MeterProvider {
    /** Export the recorded metrics. */
    readonly forceFlush: () => Promise<void>;
    /** Export the recorded metrics and stop. */
    readonly shutdown: () => Promise<void>;
}

/** The meter providers of a realm. */
export const TelemetryMeterProvider = {
    /** Record no metrics, as browsers do, whose spans and logs are their measure. */
    none(): TelemetryMeterProvider {
        return {
            getMeter: () => createNoopMeter(),
            forceFlush: async () => {},
            shutdown: async () => {},
        };
    },
};

/** Configure one application's identity and its three telemetry providers. */
export interface TelemetryOptions {
    /** The running service or frontend name. */
    readonly name: string;
    /** The deployed package version, the release every signal names. */
    readonly version: string;
    /** The HTTP propagator, W3C trace context and baggage by default. */
    readonly propagator?: TextMapPropagator;
    /** The lowest level of the log records the packages emit, info by default. */
    readonly level?: Level;
    /** Make the application's meter provider for its resource. */
    readonly meters: (resource: Resource) => TelemetryMeterProvider;
    /** Build the trace and log setup, which may count on the application's meters. */
    readonly signals: (meters: TelemetryMeterProvider) => TelemetrySetup;
    /** Report the failures of the SDK and of its exports. */
    readonly report: (error: Error) => void;
}

/** The trace and log setup of an application's telemetry. */
export interface TelemetrySetup {
    /** Trace processors, sampling, and limits. */
    readonly traces: Omit<TracerProviderOptions, "resource">;
    /** Log processors and limits. */
    readonly logs: Omit<LoggerProviderOptions, "resource">;
}

/** The global scope whose uncaught failures its telemetry captures: a window's or a worker's. */
export interface CaptureScope {
    /** Listen to the scope's uncaught errors and unhandled rejections until a signal aborts. */
    readonly addEventListener: {
        (
            type: "error",
            listener: (
                event: Pick<Event, "preventDefault"> & {
                    readonly error: unknown;
                    readonly message: string;
                },
            ) => void,
            options: { readonly signal: AbortSignal },
        ): void;
        (
            type: "unhandledrejection",
            listener: (event: Pick<Event, "preventDefault"> & { readonly reason: unknown }) => void,
            options: { readonly signal: AbortSignal },
        ): void;
    };
}

/** Install a realm's capture of uncaught failures into running telemetry. */
export type Capture = (telemetry: Telemetry) => () => void;

/** One application's trace, metric and log providers, exporting through its options. */
export class Telemetry {
    // NOTE #Architecture: OpenTelemetry's SDK warns through one process-wide logger and error handler
    /** The running telemetries, which the SDK's one logger and error handler warn. */
    static readonly #running = new Set<Telemetry>();

    /** The HTTP trace context and baggage propagator. */
    readonly propagator: TextMapPropagator;
    /** Report a failure of the SDK or of an export, as the options report it. */
    readonly report: (error: unknown) => void;
    /** The manager of the context active in the running work. */
    readonly context: ContextManager;
    /** The trace provider. */
    readonly tracers: TracerProvider;
    /** The metric provider. */
    readonly meters: TelemetryMeterProvider;
    /** The structured log provider. */
    readonly loggers: LoggerProvider;
    /** The lowest level of the log records the packages emit. */
    readonly level: Level;
    /** The clock the sessions start on and the spans and log records are stamped on. */
    readonly clock: Environment["clock"];
    /** The clock durations are measured on, the host's as the sessions' is. */
    readonly monotonic: Environment["telemetry"]["monotonic"];
    /** The work to run as objects are collected. */
    readonly finalizers: Environment["telemetry"]["finalizers"];
    /** The application's own logger, recording uncaught failures and sessions. */
    readonly #logger: Logger;
    /** The counter of ended sessions by status. */
    readonly #sessionCount: Counter;
    /** The processor stamping signals with the running session. */
    readonly #sessionProcessor: SessionProcessor;
    /** Remove only registrations made by this instance. */
    readonly #unregister: (() => void)[] = [];
    /** The shared shutdown operation, absent before the first shutdown. */
    #stopped: Promise<void> | undefined;
    /** The flush in progress, settled. */
    #flushing: Promise<void> = Promise.resolve();
    /** The flush queued behind the one in progress, which later calls it covers join. */
    #queued:
        | { readonly signals: ReadonlySet<OtlpSignal>; readonly flushing: Promise<void> }
        | undefined;

    /** The processors every ended span passes, another process's included. */
    readonly #spanProcessors: readonly SpanProcessor[];

    /** Construct providers on an environment's clock and randomness. */
    constructor(
        options: TelemetryOptions,
        context: ContextManager,
        attributes: Attributes,
        environment: Pick<Environment, "clock" | "random">,
    ) {
        // select propagation, and keep the context and the clock
        this.propagator = options.propagator ?? W3C_PROPAGATOR;
        this.level = options.level ?? "info";
        this.context = context;
        this.report = (error) =>
            options.report(error instanceof Error ? error : new Error(String(error)));
        this.clock = environment.clock;
        this.monotonic = Clock.monotonic;
        this.finalizers = new FinalizationRegistry((finalize) => finalize());
        this.#sessionProcessor = new SessionProcessor(environment.random);

        // identify every signal with the same resource
        const resource = resourceFromAttributes({
            "service.name": options.name,
            "service.version": options.version,
            ...attributes,
        });
        this.meters = options.meters(resource);
        const { traces, logs } = options.signals(this.meters);
        this.#spanProcessors = [
            this.#sessionProcessor.spans,
            ...(traces.spanProcessors ?? []).map((each) => this.#rootSpans(each)),
        ];
        this.tracers = new TracerProvider({
            idGenerator: new TraceIdGenerator(environment),
            ...traces,
            spanProcessors: [...this.#spanProcessors],
            resource,
        });
        this.loggers = new LoggerProvider({
            ...logs,
            processors: [
                this.#sessionProcessor.logs,
                ...(logs.processors ?? []).map((each) => this.#rootLogs(each)),
            ],
            resource,
        });

        // count sessions and record failures on the application's own instruments
        this.#logger = this.loggers.getLogger(options.name, options.version);
        this.#sessionCount = this.meters
            .getMeter(options.name, options.version)
            .createCounter("session.count", {
                unit: "{session}",
                description: "The sessions that ended, by how they ended.",
                valueType: ValueType.INT,
            });
    }

    /** Run work in the active context without tracing it. */
    untraced<Result>(work: () => Result): Result {
        return this.context.with(suppressTracing(this.context.active()), work);
    }

    /** Report whether the active context traces, false inside an untraced run. */
    isTraced(): boolean {
        return !isTracingSuppressed(this.context.active());
    }

    /** Take another process's ended spans through the span processors, with their durations. */
    ingestSpans(spans: readonly ReadableSpan[]): void {
        for (const span of spans) {
            for (const processor of this.#spanProcessors) {
                processor.onEnd(span);
            }
            recordSpanDuration(this.meters, span);
        }
    }

    /** Record an uncaught failure as an error log record in the active trace. */
    capture(error: unknown): void {
        emitException(this.#logger, exceptionAttributes(error, true), this);
    }

    /** Record a scope's uncaught errors and unhandled rejections, exporting each at once. */
    captureFailures(scope: CaptureScope): () => void {
        // record each failure and export it, silencing an abort
        const record = (event: Pick<Event, "preventDefault">, failure: unknown) => {
            if (Failure.isAbort(failure)) {
                event.preventDefault();
            } else {
                this.capture(failure);
                void this.flush().catch(this.report);
            }
        };

        // listen for failures until the telemetry shuts down
        const listening = new AbortController();
        const { signal } = listening;
        scope.addEventListener("error", (event) => record(event, event.error ?? event.message), {
            signal,
        });
        scope.addEventListener("unhandledrejection", (event) => record(event, event.reason), {
            signal,
        });

        return () => listening.abort();
    }

    /** Start a session of a person using the application, ending the running one. */
    startSession(): Session {
        // end the running session and start the next one
        this.endSession();
        const session = this.#sessionProcessor.start(this.clock.now());
        this.#logger.emit({
            eventName: SESSION_EVENTS.start,
            severityNumber: SeverityNumber.INFO,
            severityText: "INFO",
            context: this.context.active(),
            timestamp: this.clock.now(),
            observedTimestamp: this.clock.now(),
        });

        return session;
    }

    /** End the running session, recording how it ended and counting it by its status. */
    endSession(): Session | undefined {
        // record the end in the session before closing it
        const session = this.#sessionProcessor.session;
        if (session === undefined) {
            return undefined;
        }
        this.#logger.emit({
            eventName: SESSION_EVENTS.end,
            severityNumber: SeverityNumber.INFO,
            severityText: "INFO",
            attributes: { [SESSION_STATUS_ATTRIBUTE]: session.status },
            context: this.context.active(),
            timestamp: this.clock.now(),
            observedTimestamp: this.clock.now(),
        });
        this.#sessionCount.add(1, { [SESSION_STATUS_ATTRIBUTE]: session.status });

        return this.#sessionProcessor.end();
    }

    /** Start telemetry in a context manager, reporting SDK warnings and capturing failures. */
    static async start(
        options: TelemetryOptions,
        context: ContextManager,
        attributes: Attributes,
        environment: Pick<Environment, "clock" | "random">,
        capture?: Capture,
    ): Promise<Telemetry> {
        const telemetry = new Telemetry(options, context.enable(), attributes, environment);

        // pass the SDK's warnings to the telemetry, then capture failures
        try {
            telemetry.#unregister.push(Telemetry.#listen(telemetry));
            if (capture !== undefined) {
                telemetry.#unregister.push(capture(telemetry));
            }
        } catch (error) {
            // preserve the registration failure if cleanup also fails
            try {
                await telemetry.shutdown();
            } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], "telemetry initialization failed", {
                    cause: cleanupError,
                });
            }

            throw error;
        }

        return telemetry;
    }

    /** Hand a processor each ended span untraced in the root context. */
    #rootSpans(processor: SpanProcessor): SpanProcessor {
        return {
            onStart: (span, parent) => processor.onStart(span, parent),
            onEnd: (span) =>
                this.context.with(suppressTracing(ROOT_CONTEXT), () => processor.onEnd(span)),
            forceFlush: () => this.untraced(() => processor.forceFlush()),
            shutdown: () => this.untraced(() => processor.shutdown()),
        };
    }

    /** Hand a processor each emitted record untraced in the root context. */
    #rootLogs(processor: LogRecordProcessor): LogRecordProcessor {
        return {
            onEmit: (record, emitted) =>
                this.context.with(suppressTracing(ROOT_CONTEXT), () =>
                    processor.onEmit(record, emitted),
                ),
            forceFlush: () => this.untraced(() => processor.forceFlush()),
            shutdown: () => this.untraced(() => processor.shutdown()),
        };
    }

    /** Pass the SDK's warnings and failures to a telemetry until the returned removal. */
    static #listen(telemetry: Telemetry): () => void {
        // install the logger and the error handler with the first telemetry
        if (Telemetry.#running.size === 0) {
            const warn = (message: string, ...details: unknown[]) => {
                for (const running of Telemetry.#running) {
                    running.#warn(message, details);
                }
            };
            const fail = (message: string, ...details: unknown[]) => {
                for (const running of Telemetry.#running) {
                    running.#fail(message, details);
                }
            };
            diag.setLogger(
                { error: fail, warn, info: ignore, debug: ignore, verbose: ignore },
                DiagLogLevel.WARN,
            );
            setGlobalErrorHandler((error) => fail("telemetry failed", error));
        }
        Telemetry.#running.add(telemetry);

        // remove the telemetry, and the logger with the last one
        return () => {
            Telemetry.#running.delete(telemetry);
            if (Telemetry.#running.size === 0) {
                diag.disable();
                setGlobalErrorHandler(loggingErrorHandler());
            }
        };
    }

    /** Log an SDK warning with its details. */
    #warn(message: string, details: readonly unknown[]): void {
        // emit one record at warn
        this.#logger.emit({
            eventName: WARNED_EVENT,
            severityNumber: SeverityNumber.WARN,
            severityText: "WARN",
            attributes: {
                [WARNING_MESSAGE_ATTRIBUTE]: message,
                [WARNING_DETAILS_ATTRIBUTE]: details.map(String),
            },
            context: this.context.active(),
            timestamp: this.clock.now(),
            observedTimestamp: this.clock.now(),
        });
    }

    /** Report an SDK failure, with an error among its details as the cause. */
    #fail(message: string, details: readonly unknown[]): void {
        const cause = details.find((detail) => detail instanceof Error);
        const text = details.filter((detail) => detail !== cause).map(String);
        this.report(new Error([message, ...text].join(" "), cause === undefined ? {} : { cause }));
    }

    /** Export buffered signals, every one by default, after the flush in progress. */
    flush(signals: readonly OtlpSignal[] = OtlpSignal.all): Promise<void> {
        // refuse a flush once stopped
        if (this.#stopped) {
            return Promise.reject(new Error("telemetry is shut down"));
        }

        // join a queued flush covering these signals
        const queued = this.#queued;
        if (queued !== undefined && signals.every((signal) => queued.signals.has(signal))) {
            return queued.flushing;
        }

        // queue it after the one in progress, keeping the chain settled
        const flushing = this.#flushing.then(() => {
            // start it, letting later calls queue another
            if (this.#queued?.flushing === flushing) {
                this.#queued = undefined;
            }
            const providers = { traces: this.tracers, metrics: this.meters, logs: this.loggers };

            return complete(signals.map((signal) => providers[signal].forceFlush()));
        });
        this.#queued = { signals: new Set(signals), flushing };
        this.#flushing = flushing.catch(() => {});

        return flushing;
    }

    /** Export the buffered signals and stop, then remove the SDK logger and the capture. */
    shutdown(): Promise<void> {
        if (this.#stopped) {
            return this.#stopped;
        }

        // stop every provider, reporting its failures
        const stopping = complete([
            this.tracers.shutdown(),
            this.meters.shutdown(),
            this.loggers.shutdown(),
        ]);

        // then release the registrations and stop the context manager
        this.#stopped = stopping.finally(() => {
            for (const unregister of this.#unregister.splice(0).toReversed()) {
                unregister();
            }
            this.context.disable();
        });

        return this.#stopped;
    }
}

/** Wait for every provider and report every failure. */
async function complete(operations: Promise<void>[]): Promise<void> {
    const results = await Promise.allSettled(operations);
    const errors = results.flatMap((result): unknown[] =>
        result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length > 0) {
        throw new AggregateError(errors, "telemetry export failed");
    }
}

/** Drop an SDK message below a warning. */
function ignore(): void {}
