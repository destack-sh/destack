import { Version } from "@destack/schema";
import {
    type Attributes,
    type ContextManager,
    SeverityNumber,
    SpanStatusCode,
} from "@opentelemetry/api";
import {
    AlwaysOnSampler,
    type ReadableSpan,
    type Sampler,
    type SpanProcessor,
    TracerProvider,
} from "@opentelemetry/sdk-trace";
import { MeterProvider, type MetricReader } from "@opentelemetry/sdk-metrics";
export { ManualReader } from "./reader.ts";
import {
    SPAN_ELAPSED_ATTRIBUTE,
    SPAN_LEVEL_ATTRIBUTE,
    SPAN_LASTING_ATTRIBUTE,
    SPAN_OUTERMOST_ATTRIBUTE,
    SPAN_TOTALS_ATTRIBUTE,
} from "./runner.ts";
import { Level } from "./level.ts";
import { EXCEPTION_EVENT } from "./exception.ts";
import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import {
    type LogRecordExporter,
    type LogRecordProcessor,
    LoggerProvider,
    type ReadableLogRecord,
    SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { Failure } from "@destack/error";
import type { Clock } from "../clock/clock.ts";
import { Telemetry } from "./telemetry.ts";

/** The variable naming the lowest level a process prints locally, info when absent. */
export const LOG_LEVEL_VARIABLE = "DESTACK_LOG_LEVEL";

/** The variable naming how a process prints locally: line for a terminal, json for a collector. */
export const LOG_FORMAT_VARIABLE = "DESTACK_LOG_FORMAT";

/** The formats a process prints its records in: a readable line, or one JSON object per line. */
export const LOG_FORMATS = ["line", "json"] as const;

/** The milliseconds in a second, as span times count seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** The nanoseconds in a millisecond, as span times count nanoseconds beside seconds. */
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

/** The width of the longest severity a line shows, ERROR. */
const SEVERITY_WIDTH = 5;

/** How a line exporter prints: from which level, as readable lines or JSON. */
export interface LineExporterOptions {
    /** The lowest level printed. */
    readonly level: Level;
    /** The format each record prints in. */
    readonly format: LogFormat;
}

/** A format a process prints its records in. */
export type LogFormat = (typeof LOG_FORMATS)[number];

export { SeverityNumber };

/** Exports log records as lines to a runtime's own log, such as standard error or a console. */
export class LineExporter {
    /** Write one line at its severity, of a span's end or a log record. */
    readonly #write: (line: string, severity: SeverityNumber, signal: "traces" | "logs") => void;
    /** The processor writing each log record as it is emitted. */
    readonly processor: LogRecordProcessor;

    /** The processor writing each info span as one line once it ends, with its duration. */
    readonly spans: SpanProcessor;

    /** The lowest level it prints. */
    readonly level: Level;
    /** The severity of the lowest level. */
    readonly #threshold: SeverityNumber;
    /** The format each record prints in. */
    readonly #format: LogFormat;
    /** Whether a write failed, as the output's reader is gone. */
    #isClosed = false;

    /** Export through a writer of the runtime's own log, printing as the options ask. */
    constructor(
        write: (line: string, severity: SeverityNumber, signal: "traces" | "logs") => void,
        options: LineExporterOptions = LineExporter.options({}),
    ) {
        // keep the writer, the threshold and the format, and process records and spans as they end
        this.#write = write;
        this.level = options.level;
        [this.#threshold] = Level.severity(options.level);
        this.#format = options.format;
        this.processor = new SimpleLogRecordProcessor({ exporter: this.logs });
        this.spans = {
            onStart: () => {},
            onEnd: (span) => this.#end(span),
            forceFlush: () => Promise.resolve(),
            shutdown: () => Promise.resolve(),
        };
    }

    /** Make telemetry writing log records and info spans as lines, with more readers. */
    telemetry(
        clock: Clock,
        context: ContextManager,
        {
            spans = [],
            metrics = [],
            logs = [],
            sampler = new AlwaysOnSampler(),
        }: {
            readonly spans?: readonly SpanProcessor[];
            readonly metrics?: readonly MetricReader[];
            readonly logs?: readonly LogRecordProcessor[];
            /** The sampler of the traces, which keeps every one by default. */
            readonly sampler?: Sampler;
        } = {},
    ): Telemetry {
        return {
            ...Telemetry.none(clock, context),
            tracers: new TracerProvider({
                sampler,
                spanProcessors: [this.spans, ...spans],
            }),
            loggers: new LoggerProvider({ processors: [this.processor, ...logs] }),
            level: this.level,
            meters: new MeterProvider({ readers: [...metrics] }),
            // write the spans another process ended, such as a compiler's, as lines too
            ingestSpans: (ended) => {
                for (const span of ended) {
                    this.spans.onEnd(span);
                }
            },
        };
    }

    /** Write an ended span from the threshold on as a line, a failed one as an error. */
    #end(span: ReadableSpan): void {
        // split off the span's marks, and leave out its counted totals
        const {
            [SPAN_LEVEL_ATTRIBUTE]: marked,
            [SPAN_TOTALS_ATTRIBUTE]: totals,
            [SPAN_OUTERMOST_ATTRIBUTE]: _outermost,
            [SPAN_LASTING_ATTRIBUTE]: _lasting,
            [SPAN_ELAPSED_ATTRIBUTE]: _elapsed,
            ...attributed
        } = span.attributes;
        const counted = new Set(Array.isArray(totals) ? totals : []);
        const attributes = Object.fromEntries(
            Object.entries(attributed).filter(([key]) => !counted.has(key)),
        );

        // read the span's level, error when failed, and leave out spans below the threshold
        const isFailed = span.status.code === SpanStatusCode.ERROR;
        const level = isFailed
            ? "error"
            : typeof marked === "string"
              ? Level.parse(marked)
              : "debug";
        if (Level.severity(level)[0] < this.#threshold) {
            return;
        }

        // write the span's end with its duration, trace, parent and links, a failed one as an error
        const { traceId, spanId } = span.spanContext();
        const parent = span.parentSpanContext?.spanId;
        const links = span.links.map((link) => `${link.context.traceId}-${link.context.spanId}`);
        const [seconds, nanoseconds] = span.endTime;
        const at = seconds * MILLISECONDS_PER_SECOND + nanoseconds / NANOSECONDS_PER_MILLISECOND;
        const [spent, spentNanoseconds] = span.duration;
        const duration = Math.round(
            spent * MILLISECONDS_PER_SECOND + spentNanoseconds / NANOSECONDS_PER_MILLISECOND,
        );
        const severity = isFailed ? SeverityNumber.ERROR : SeverityNumber.INFO;
        const line = this.#render(at, isFailed ? "ERROR" : "INFO", span.name, {
            ...attributes,
            ...(isFailed ? LineExporter.#failure(span) : {}),
            duration_ms: duration,
            trace_id: traceId,
            span_id: spanId,
            ...(parent === undefined ? {} : { parent_span_id: parent }),
            ...(links.length === 0 ? {} : { links: links.join(",") }),
        });
        this.#print(`${line}\n`, severity, "traces");
    }

    /** Read the attributes of a failed span's last exception, else its status message. */
    static #failure(span: ReadableSpan): Attributes {
        // read the last exception, which ended the span
        const raised = span.events.findLast((event) => event.name === EXCEPTION_EVENT)?.attributes;
        if (raised !== undefined) {
            return Object.fromEntries(
                Object.entries(raised).filter(([key]) => key.startsWith("exception.")),
            );
        }

        return span.status.message === undefined ? {} : { "error.message": span.status.message };
    }

    /** Write a line until a write fails, raising that failure once, as a broken pipe does. */
    #print(line: string, severity: SeverityNumber, signal: "traces" | "logs"): void {
        // drop lines once the output failed, so its failure never writes through it again
        if (this.#isClosed) {
            return;
        }
        try {
            this.#write(line, severity, signal);
        } catch (error) {
            this.#isClosed = true;
            throw error;
        }
    }

    /** The log record exporter, writing each record as one line, an exception with its stack. */
    readonly logs: LogRecordExporter = {
        export: (records: ReadableLogRecord[], done: (result: ExportResult) => void) => {
            for (const record of records) {
                // write each record from the threshold on
                const severity = record.severityNumber ?? SeverityNumber.UNSPECIFIED;
                if (severity >= this.#threshold) {
                    this.#print(`${this.#record(record)}\n`, severity, "logs");
                }
            }
            done({ code: ExportResultCode.SUCCESS });
        },
        shutdown: () => Promise.resolve(),
        forceFlush: () => Promise.resolve(),
    };

    /** Read a process's options from its variables: info and readable lines when absent. */
    static options(variables: Readonly<Record<string, string | undefined>>): LineExporterOptions {
        // read the level and the format, refusing any other format
        const level = Level.parse(variables[LOG_LEVEL_VARIABLE] ?? "info");
        const name = variables[LOG_FORMAT_VARIABLE] ?? "line";
        const format = LOG_FORMATS.find((each) => each === name);
        if (format === undefined) {
            throw new TypeError(`log format '${name}' is invalid: use line or json`);
        }

        return { level, format };
    }

    /** Make a console log at a level, or none for a release that asks none. */
    static at(version: string, level: string | null): LineExporter | undefined {
        // stay quiet in a release
        if (Version.isRelease(version) && level === null) {
            return undefined;
        }

        return new LineExporter(
            LineExporter.console,
            LineExporter.options({ [LOG_LEVEL_VARIABLE]: level ?? undefined }),
        );
    }

    /** Write a line to the runtime's console, an error's as an error, on any runtime. */
    static console(this: void, line: string, severity: SeverityNumber): void {
        const text = line.trimEnd();
        if (severity >= SeverityNumber.ERROR) {
            console.error(text);
        }
        // write any other record as a log
        else {
            console.log(text);
        }
    }

    /** Report a failure of telemetry itself to the runtime's console, as a warning. */
    static reportToConsole(this: void, error: Error): void {
        // write the error and each cause into the text
        const causes = Failure.causes(error).map((each) => Failure.message(each));
        console.warn(`telemetry failed: ${causes.join(": ")}`, error);
    }

    /** Render a log record in the exporter's format, with the span it was written in. */
    #record(record: ReadableLogRecord): string {
        // read the record's name, severity and time
        const name = record.eventName ?? textOf(record.body);
        const severity = String(record.severityText ?? SeverityNumber[record.severityNumber ?? 0]);
        const [seconds, nanoseconds] = record.hrTime;
        const at = seconds * MILLISECONDS_PER_SECOND + nanoseconds / NANOSECONDS_PER_MILLISECOND;

        // join the record to the span it was written in, as span lines are
        const context = record.spanContext;
        const attributes = {
            ...record.attributes,
            ...(context === undefined
                ? {}
                : { trace_id: context.traceId, span_id: context.spanId }),
        };

        return this.#render(at, severity, name, attributes);
    }

    /** Render a record in the exporter's format: a readable line, or one JSON object. */
    #render(at: number, severity: string, name: string, attributes: Attributes): string {
        // write a readable line for a terminal
        if (this.#format === "line") {
            return LineExporter.format(at, severity, name, attributes);
        }

        // write one JSON object for a collector, its fields beside the time, level and name
        return JSON.stringify({
            time: new Date(at).toISOString(),
            level: severity,
            name,
            ...attributes,
        });
    }

    /** Format a line: time of day, severity, name, attributes as key=value, and any exception. */
    static format(at: number, severity: string, name: string, attributes: Attributes): string {
        // stamp the time of day with milliseconds and list the attributes beside the exception's
        const time = new Date(at).toISOString().slice(11, 23);
        const listed = LineExporter.attributes(
            Object.fromEntries(
                Object.entries(attributes).filter(([key]) => !key.startsWith("exception.")),
            ),
        );
        const separated = listed === "" ? "" : ` ${listed}`;

        // add an exception's type, message and stack
        const message = attributes["exception.message"];
        const stack = attributes["exception.stacktrace"];
        const type = textOf(attributes["exception.type"] ?? "Error");
        const thrown = message === undefined ? "" : ` ${type}: ${textOf(message)}`;
        const trace = stack === undefined ? "" : `\n${textOf(stack)}`;

        return `${time} ${severity.padEnd(SEVERITY_WIDTH)} ${name}${separated}${thrown}${trace}`;
    }

    /** Write a line's attributes as logfmt key=value text, quoting text with spaces or quotes. */
    static attributes(attributes: Readonly<Record<string, unknown>>): string {
        return Object.entries(attributes)
            .map(([key, value]) => `${key}=${valueOf(value)}`)
            .join(" ");
    }
}

/** Read an attribute's value as a line shows it, quoting text with spaces or quotes. */
function valueOf(value: unknown): string {
    const text = textOf(value);

    return typeof value === "string" && /[\s"=]/u.test(value) ? JSON.stringify(value) : text;
}

/** Read a log value as text: a string as it is, anything else as JSON. */
function textOf(value: unknown): string {
    return typeof value === "string" ? value : JSON.stringify(value);
}
