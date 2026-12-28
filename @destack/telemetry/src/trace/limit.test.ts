import { expect, test } from "@destack/test";
import { ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from "@opentelemetry/sdk-trace";
import { SpanLimiter } from "./limit.ts";

test("limit spans per trace and minute", async () => {
    // pass at most two spans of a trace and four of a minute
    let now = 0;
    const reached: string[] = [];
    const exporter = new InMemorySpanExporter();
    const limiter = new SpanLimiter(
        new SimpleSpanProcessor({ exporter }),
        { trace: 2, minute: 4 },
        { now: () => now },
        (limit) => reached.push(`${limit} at ${now}`),
    );
    const tracer = new TracerProvider({ spanProcessors: [limiter] }).getTracer("limit");

    // end the children of a request, then the request
    const request = (name: string, count: number, traceId: string) => {
        const caller = trace.setSpanContext(ROOT_CONTEXT, {
            traceId,
            spanId: "00000000000000aa",
            traceFlags: TraceFlags.SAMPLED,
            isRemote: true,
        });
        const root = tracer.startSpan(name, {}, caller);
        const context = trace.setSpan(caller, root);
        for (let index = 0; index < count; index += 1) {
            tracer.startSpan(`${name} ${index}`, {}, context).end();
        }
        root.end();
    };
    request("page", 4, "0192f3a4b5c600000000000000000001");
    request("save", 3, "0192f3a4b5c600000000000000000002");

    // count the next minute anew
    now = 60_000;
    request("late", 1, "0192f3a4b5c600000000000000000003");
    await limiter.forceFlush();

    // expect the spans within both limits
    expect({ names: exporter.getFinishedSpans().map(({ name }) => name), reached }).toEqual({
        names: ["page 0", "page 1", "page", "save 0", "late 0", "late"],
        reached: ["trace at 0"],
    });
});
