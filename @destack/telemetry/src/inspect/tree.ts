import type { ReadableSpan } from "@opentelemetry/sdk-trace";

/** A run's spans as trees, each span's parent at hand. */
export class SpanTree {
    /** Each span by its identifier. */
    readonly #spans: ReadonlyMap<string, ReadableSpan>;

    /** Take a run's spans, linking each to its recorded parent. */
    constructor(spans: readonly ReadableSpan[]) {
        this.#spans = new Map(spans.map((span) => [span.spanContext().spanId, span]));
    }

    /** Read a span's parent, absent for a root or a parent the run did not record. */
    parent(span: ReadableSpan): ReadableSpan | undefined {
        const parent = span.parentSpanContext?.spanId;

        return parent === undefined ? undefined : this.#spans.get(parent);
    }

    /** List a span's ancestors, nearest first. */
    ancestors(span: ReadableSpan): ReadableSpan[] {
        const ancestors: ReadableSpan[] = [];
        for (let parent = this.parent(span); parent !== undefined; parent = this.parent(parent)) {
            ancestors.push(parent);
        }

        return ancestors;
    }
}
