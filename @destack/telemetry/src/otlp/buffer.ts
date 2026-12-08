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
