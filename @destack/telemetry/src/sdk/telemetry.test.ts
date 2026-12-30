import { testSimulation } from "@destack/test/world";
import { createContextKey, diag, ROOT_CONTEXT } from "@opentelemetry/api";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import type { LogRecordProcessor } from "@opentelemetry/sdk-logs";
import type { Telemetry } from "./telemetry.ts";
import type { Clock } from "@destack/environment";
import { expect, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { OtlpExporter } from "../otlp/index.ts";
import { startTelemetry } from "../bun/index.ts";
import { OtlpMetricExporter } from "../otlp/index.ts";

/** The instrumented package. */
const source = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
};

/** The log records of an OTLP/JSON export, as far as the SDK warnings state them. */
const LogsExport = schema.looseObject({
    resourceLogs: schema.array(
        schema.looseObject({
            scopeLogs: schema.array(
                schema.looseObject({
                    logRecords: schema.array(
                        schema.looseObject({
                            eventName: schema.string().exactOptional(),
                            severityText: schema.string().exactOptional(),
                            attributes: schema.array(
                                schema.looseObject({
                                    key: schema.string(),
                                    value: schema.looseObject({
                                        stringValue: schema.string().exactOptional(),
                                        arrayValue: schema
                                            .looseObject({
                                                values: schema
                                                    .array(
                                                        schema.looseObject({
                                                            stringValue: schema.string(),
                                                        }),
                                                    )
                                                    .exactOptional(),
                                            })
                                            .exactOptional(),
                                    }),
                                }),
                            ),
                        }),
                    ),
                }),
            ),
        }),
    ),
});

/** Build options exporting and reporting nowhere. */
function options(clock: Clock) {
    const exporter = new OtlpExporter(
        async () => {},
        () => {},
        clock,
    );

    return exporter.options(source, {
        local: undefined,
        meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
    });
}

/** Read the SDK warnings among the log records of an OTLP/JSON export. */
function warnings(body: Uint8Array): unknown[] {
    // read each record's event, severity and attributes
    const exported = LogsExport.parse(JSON.parse(new TextDecoder().decode(body)));
    const records = exported.resourceLogs.flatMap((resource) =>
        resource.scopeLogs.flatMap((scope) => scope.logRecords),
    );

    return records
        .filter((record) => record.eventName === "destack.telemetry.warned")
        .map((record) => ({
            event: record.eventName,
            severity: record.severityText,
            attributes: Object.fromEntries(
                record.attributes.map(({ key, value }) => [
                    key,
                    value.stringValue ?? value.arrayValue?.values?.map((each) => each.stringValue),
                ]),
            ),
        }));
}

/** Describe the log record of an SDK warning. */
function warned(message: string, details: readonly string[]) {
    return {
        event: "destack.telemetry.warned",
        severity: "WARN",
        attributes: {
            "destack.telemetry.message": message,
            "destack.telemetry.details": details,
        },
    };
}

test("log SDK warnings and report SDK failures", async () => {
    // start two telemetries, each keeping the failures reported and the log records sent
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const start = async () => {
        const reported: string[] = [];
        const logged: unknown[] = [];
        const exporter = new OtlpExporter(
            async (signal, body) => {
                if (signal === "logs") {
                    logged.push(...warnings(body));
                }
            },
            (error) => reported.push(error.message),
            environment.clock,
        );
        const telemetry = await startTelemetry(
            exporter.options(source, {
                local: undefined,
                meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
            }),
            environment,
        );

        return { telemetry, reported, logged };
    };
    const first = await start();
    const second = await start();

    // warn and fail while both run, once one stopped, and once none runs
    diag.warn("Dropped 2 spans because maxQueueSize reached", "queue", 2048);
    diag.error("export failed");
    await first.telemetry.shutdown();
    diag.warn("second running");
    diag.error("second failed");
    await second.telemetry.shutdown();
    diag.warn("none running");

    // log each warning at warn with its message and details, and report each failure
    const dropped = warned("Dropped 2 spans because maxQueueSize reached", ["queue", "2048"]);
    expect({
        first: { reported: first.reported, logged: first.logged },
        second: { reported: second.reported, logged: second.logged },
    }).toEqual({
        first: { reported: ["export failed"], logged: [dropped] },
        second: {
            reported: ["export failed", "second failed"],
            logged: [dropped, warned("second running", [])],
        },
    });
});

test("share one shutdown", async () => {
    // start twice in one process, as two worlds do
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const first = await startTelemetry(options(environment.clock), environment);
    const competing = await startTelemetry(options(environment.clock), environment).then(
        async (started) => {
            await started.shutdown();

            return "started";
        },
        (error: unknown) => String(error),
    );

    // shut down once for every caller, and refuse flushing a stopped one
    const shutdowns = [first.shutdown(), first.shutdown()];
    await Promise.all(shutdowns);
    const flushed = await first.flush().then(
        () => "flushed",
        (error: unknown) => String(error),
    );
    const second = await startTelemetry(options(environment.clock), environment);
    await second.shutdown();

    expect({ competing, isShared: shutdowns[0] === shutdowns[1], flushed }).toEqual({
        competing: "started",
        isShared: true,
        flushed: "Error: telemetry is shut down",
    });
});

test("hand exporting processors the root context", async () => {
    // record the active request at each span end and each emitted record
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const request = createContextKey("request");
    const seen: unknown[] = [];
    let telemetry: Telemetry | undefined;
    const active = () => telemetry?.context.active().getValue(request) ?? "root";
    const spans: SpanProcessor = {
        onStart: () => {},
        onEnd: () => seen.push(["span", active()]),
        forceFlush: async () => {},
        shutdown: async () => {},
    };
    const logs: LogRecordProcessor = {
        onEmit: () => seen.push(["log", active()]),
        forceFlush: async () => {},
        shutdown: async () => {},
    };
    telemetry = await startTelemetry(
        {
            ...options(environment.clock),
            signals: () => ({ traces: { spanProcessors: [spans] }, logs: { processors: [logs] } }),
        },
        environment,
    );

    // end a span and emit a record while a request is active
    const inside = ROOT_CONTEXT.setValue(request, "request");
    telemetry.context.with(inside, () => {
        telemetry?.tracers.getTracer(source.name).startSpan("answer").end();
        telemetry?.loggers.getLogger(source.name).emit({ eventName: "answered" });
    });
    await telemetry.shutdown();

    // see the root context in both
    expect(seen).toEqual([
        ["span", "root"],
        ["log", "root"],
    ]);
});

test("export no delivery spans", async () => {
    // start a delivery span at each end and each flush, as an instrumented exporter does
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const ended: string[] = [];
    let telemetry: Telemetry | undefined;
    const deliver = () =>
        telemetry?.tracers
            .getTracer(source.name)
            .startSpan("deliver", {}, telemetry.context.active())
            .end();
    const spans: SpanProcessor = {
        onStart: () => {},
        onEnd: (span) => {
            ended.push(span.name);
            deliver();
        },
        forceFlush: async () => deliver(),
        shutdown: async () => {},
    };
    telemetry = await startTelemetry(
        {
            ...options(environment.clock),
            signals: () => ({ traces: { spanProcessors: [spans] }, logs: {} }),
        },
        environment,
    );

    // end one span, then flush idle twice
    telemetry.tracers.getTracer(source.name).startSpan("answer").end();
    await telemetry.flush();
    await telemetry.flush();
    await telemetry.shutdown();

    // see the answer alone
    expect(ended).toEqual(["answer"]);
});

test("flush per request", async () => {
    // record a span, a log record and a counter on telemetry recording each signal it sends
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const sent: string[] = [];
    const exporter = new OtlpExporter(
        async (signal) => {
            sent.push(signal);
        },
        () => {},
        environment.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            ratio: 1,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );
    telemetry.tracers.getTracer(source.name).startSpan("answer").end();
    telemetry.loggers.getLogger(source.name).emit({ eventName: "answered" });
    telemetry.meters.getMeter(source.name).createCounter("answers").add(1);

    // send the records at the request's flush, then the metrics at the application's
    await telemetry.flush(["traces", "logs"]);
    const records = sent.splice(0).toSorted();
    await telemetry.flush();
    const flushed = sent.splice(0);
    await telemetry.shutdown();
    expect({ records, flushed }).toEqual({ records: ["logs", "traces"], flushed: ["metrics"] });
});

test("join pending flushes", async () => {
    // record a span, then hold the first export until released
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const sent: string[] = [];
    const held = Promise.withResolvers<void>();
    const exporter = new OtlpExporter(
        async (signal) => {
            sent.push(signal);
            if (sent.length === 1) {
                await held.promise;
            }
        },
        () => {},
        environment.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            ratio: 1,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );
    const span = () => telemetry.tracers.getTracer(source.name).startSpan("answer").end();
    span();

    // ask for flushes while the first exports, then release it
    const first = telemetry.flush(["traces", "logs"]);
    await simulation.scheduler.yield();
    span();
    const queued = [
        telemetry.flush(),
        telemetry.flush(["traces", "logs"]),
        telemetry.flush(["logs"]),
    ];
    held.resolve();
    await Promise.all([first, ...queued]);
    await telemetry.shutdown();

    // export the first span, then the second once, in the one full flush the others joined
    expect({ sent, isJoined: queued[1] === queued[0] && queued[2] === queued[0] }).toEqual({
        sent: ["traces", "traces"],
        isJoined: true,
    });
});
