import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { expect, test } from "@destack/test";
import { SpanTable } from "./table.ts";

/** List every field of an ended span, as the SDK ends it. */
function fieldsOf(span: ReadableSpan) {
    return {
        name: span.name,
        kind: span.kind,
        context: span.spanContext(),
        parent: span.parentSpanContext,
        startTime: span.startTime,
        endTime: span.endTime,
        duration: span.duration,
        status: span.status,
        attributes: span.attributes,
        links: span.links,
        events: span.events,
        ended: span.ended,
        resource: span.resource.attributes,
        scope: span.instrumentationScope,
        dropped: [span.droppedAttributesCount, span.droppedEventsCount, span.droppedLinksCount],
    };
}

test("read ended spans back whole", () => {
    // end a parent, and a failed child with a link and an event, keeping each as the SDK ends it
    const table = new SpanTable();
    const ended: ReadableSpan[] = [];
    const provider = new TracerProvider({
        resource: resourceFromAttributes({ "service.name": "home" }),
        spanProcessors: [
            table,
            {
                onStart: () => undefined,
                onEnd: (span) => ended.push(span),
                forceFlush: () => Promise.resolve(),
                shutdown: () => Promise.resolve(),
            },
        ],
    });
    const tracer = provider.getTracer("scope", "1.0.0");
    const parent = tracer.startSpan("parent", {
        kind: SpanKind.SERVER,
        attributes: { "db.query.text": "select 1", count: 2, ids: ["a", "b"] },
    });
    parent.end();
    const child = tracer.startSpan("child", {
        attributes: { "db.query.text": "select 1", isCached: false },
        links: [{ context: parent.spanContext() }],
    });
    child.addEvent("retry", { attempt: 1 });
    child.setStatus({ code: SpanStatusCode.ERROR, message: "lost a race" });
    child.end();

    // read each span back with every field the SDK ended it with
    expect({
        spans: [table.span(0), table.span(1)].map(fieldsOf),
        found: [table.indexOf(parent.spanContext().spanId), table.indexOf("unknown")],
        isHostTimed: table.hostTime(1) !== undefined,
    }).toEqual({
        spans: ended.map(fieldsOf),
        found: [0, undefined],
        isHostTimed: true,
    });
});
