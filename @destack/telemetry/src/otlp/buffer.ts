import type { LogRecordProcessor, ReadableLogRecord } from "@opentelemetry/sdk-logs";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { OtlpExport } from "./request.ts";

/** The ended spans of a process, kept until a reader takes them as one traces request. */
export class SpanBuffer implements SpanProcessor {
    /** The spans ended since the last take. */
    readonly #ended: ReadableSpan[] = [];

    /** Start nothing with a span. */
    onStart(): void {}

    /** Keep an ended span. */
    onEnd(span: ReadableSpan): void {
        this.#ended.push(span);
    }

    /** Take the spans ended since the last take as an OTLP/JSON traces request. */
    take(): OtlpExport {
        return OtlpExport.traces(this.#ended.splice(0));
    }

    /** Flush nothing, as a reader takes the spans. */
    forceFlush(): Promise<void> {
        return Promise.resolve();
    }

    /** Stop nothing. */
    shutdown(): Promise<void> {
        return Promise.resolve();
    }
}

/** The emitted records of a process, kept until a reader takes them as one logs request. */
export class LogBuffer implements LogRecordProcessor {
    /** The records emitted since the last take. */
    readonly #emitted: ReadableLogRecord[] = [];

    /** Keep an emitted record. */
    onEmit(record: Parameters<LogRecordProcessor["onEmit"]>[0]): void {
        this.#emitted.push(record);
    }

    /** Take the records emitted since the last take as an OTLP/JSON logs request. */
    take(): OtlpExport {
        return OtlpExport.logs(this.#emitted.splice(0));
    }

    /** Flush nothing, as a reader takes the records. */
    forceFlush(): Promise<void> {
        return Promise.resolve();
    }

    /** Stop nothing. */
    shutdown(): Promise<void> {
        return Promise.resolve();
    }
}
