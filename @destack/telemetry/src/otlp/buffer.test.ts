import { expect, test } from "@destack/test";
import { SeverityNumber } from "@opentelemetry/api";
import { LoggerProvider } from "@opentelemetry/sdk-logs";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { LogBuffer, SpanBuffer } from "./buffer.ts";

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

test("take buffered records once", () => {
    // emit two records through a buffer
    const buffer = new LogBuffer();
    const logger = new LoggerProvider({ processors: [buffer] }).getLogger("notes");
    logger.emit({ eventName: "note.read", severityNumber: SeverityNumber.INFO });
    logger.emit({ eventName: "note.refused", severityNumber: SeverityNumber.WARN });

    // take them as one request, then nothing until another record comes
    const first = buffer.take().records();
    const second = buffer.take().records();
    expect([first.map((record) => [record.eventName, record.severityNumber]), second]).toEqual([
        [
            ["note.read", SeverityNumber.INFO],
            ["note.refused", SeverityNumber.WARN],
        ],
        [],
    ]);
});
