import { expect, test } from "@destack/test";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { SpanBuffer } from "./buffer.ts";

test("take buffered spans once", () => {
    // end two spans through a buffer
    const buffer = new SpanBuffer();
    const tracer = new TracerProvider({ spanProcessors: [buffer] }).getTracer("notes");
    tracer.startSpan("note.read").end();
    tracer.startSpan("note.write").end();

    // take them as one request, then nothing until another span ends
    const first = buffer.take().spans();
    const second = buffer.take().spans();
    expect([first.map((span) => span.name), second]).toEqual([["note.read", "note.write"], []]);
});
