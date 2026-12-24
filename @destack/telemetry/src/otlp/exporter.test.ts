import { resourceFromAttributes } from "@opentelemetry/resources";
import { type ExportResult, ExportResultCode } from "@opentelemetry/core";
import { testSimulation } from "@destack/test/world";
import { SPAN_ELAPSED_ATTRIBUTE } from "@destack/environment";
import { SimulatedClock } from "@destack/environment/simulation";
import { TelemetryScope } from "../scope/index.ts";
import { expect, test } from "@destack/test";
import { Failure } from "@destack/error";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { startTelemetry } from "../bun/index.ts";
import { OtlpExporter, type OtlpSignal } from "./exporter.ts";
import { OtlpMetricExporter } from "./metric.ts";
import { OtlpExport } from "./request.ts";

/** The instrumented package. */
const source = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
};

/** A logs request with one record, read for its attributes. */
const LogsRequest = schema.looseObject({
    resourceLogs: schema.tuple([
        schema.looseObject({
            scopeLogs: schema.tuple([
                schema.looseObject({
                    logRecords: schema.tuple([
                        schema.looseObject({
                            attributes: schema.array(
                                schema.looseObject({
                                    key: schema.string(),
                                    value: schema.unknown(),
                                }),
                            ),
                        }),
                    ]),
                }),
            ]),
        }),
    ]),
});

/** A simulated clock that records each wait and returns at once. */
class InstantClock extends SimulatedClock {
    /** The waits asked for, in milliseconds. */
    readonly waits: number[] = [];

    /** Record a wait and return at once. */
    override async sleep(milliseconds: number): Promise<void> {
        this.waits.push(milliseconds);
    }
}

test("export logs within spans", async () => {
    // deliver every request as parsed JSON
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const delivered: { signal: OtlpSignal; body: unknown }[] = [];
    const exporter = new OtlpExporter(
        async (signal, body) => {
            delivered.push({ signal, body: JSON.parse(new TextDecoder().decode(body)) });
        },
        (error) => {
            throw error;
        },
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            ratio: 1,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // log inside a span and export both
    try {
        const { log, span } = TelemetryScope.of(source, telemetry);
        await span("note.render", { blocks: 12 }, () =>
            log.info("example.note.saved", { length: 5 }),
        );
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // export the span and the record correlated by trace, each whole, apart from the span's real elapsed time
    const exported = delivered.filter(({ signal }) => signal !== "metrics");
    const correlated: unknown = JSON.parse(JSON.stringify(exported), (_key, value: unknown) =>
        Array.isArray(value)
            ? value.filter((each: { key?: unknown } | null) => each?.key !== SPAN_ELAPSED_ATTRIBUTE)
            : value,
    );
    expect(correlated).toMatchInlineSnapshot(`
      [
        {
          "body": {
            "resourceSpans": [
              {
                "resource": {
                  "attributes": [
                    {
                      "key": "service.name",
                      "value": {
                        "stringValue": "@example/notes",
                      },
                    },
                    {
                      "key": "service.version",
                      "value": {
                        "stringValue": "2026.9.0",
                      },
                    },
                    {
                      "key": "process.creation.time",
                      "value": {
                        "stringValue": "2026-10-01T00:00:00.000Z",
                      },
                    },
                  ],
                  "droppedAttributesCount": 0,
                },
                "scopeSpans": [
                  {
                    "scope": {
                      "name": "@example/notes",
                      "version": "2026.9.0",
                    },
                    "spans": [
                      {
                        "attributes": [
                          {
                            "key": "blocks",
                            "value": {
                              "intValue": 12,
                            },
                          },
                          {
                            "key": "destack.span.outermost",
                            "value": {
                              "boolValue": true,
                            },
                          },
                        ],
                        "droppedAttributesCount": 0,
                        "droppedEventsCount": 0,
                        "droppedLinksCount": 0,
                        "endTimeUnixNano": "1790812800000000000",
                        "events": [],
                        "flags": 257,
                        "kind": 1,
                        "links": [],
                        "name": "note.render",
                        "spanId": "e3440b233e0a77dc",
                        "startTimeUnixNano": "1790812800000000000",
                        "status": {
                          "code": 0,
                        },
                        "traceId": "01a0f4c2c40086a37896d7dfdfd3257b",
                      },
                    ],
                  },
                ],
              },
            ],
          },
          "signal": "traces",
        },
        {
          "body": {
            "resourceLogs": [
              {
                "resource": {
                  "attributes": [
                    {
                      "key": "service.name",
                      "value": {
                        "stringValue": "@example/notes",
                      },
                    },
                    {
                      "key": "service.version",
                      "value": {
                        "stringValue": "2026.9.0",
                      },
                    },
                    {
                      "key": "process.creation.time",
                      "value": {
                        "stringValue": "2026-10-01T00:00:00.000Z",
                      },
                    },
                  ],
                  "droppedAttributesCount": 0,
                },
                "scopeLogs": [
                  {
                    "logRecords": [
                      {
                        "attributes": [
                          {
                            "key": "length",
                            "value": {
                              "intValue": 5,
                            },
                          },
                        ],
                        "body": {},
                        "droppedAttributesCount": 0,
                        "eventName": "example.note.saved",
                        "flags": 1,
                        "observedTimeUnixNano": "1790812800000000000",
                        "severityNumber": 9,
                        "severityText": "INFO",
                        "spanId": "e3440b233e0a77dc",
                        "timeUnixNano": "1790812800000000000",
                        "traceId": "01a0f4c2c40086a37896d7dfdfd3257b",
                      },
                    ],
                    "scope": {
                      "name": "@example/notes",
                      "version": "2026.9.0",
                    },
                  },
                ],
              },
            ],
          },
          "signal": "logs",
        },
      ]
    `);
});

test("time out exports", async () => {
    // export a log through a delivery that never settles but sees its abort
    const reported: string[] = [];
    let isAborted = false;
    const exporter = new OtlpExporter(
        (_signal, _body, abort) =>
            new Promise<void>(() => {
                abort.addEventListener("abort", () => {
                    isAborted = true;
                });
            }),
        (error) => reported.push(error.name),
        { timeout: 10 },
    );
    const result = await new Promise<ExportResult>((resolve) => {
        exporter.logs.export([], resolve);
    });
    await exporter.logs.forceFlush();

    // fail the export with the timeout and abort the delivery
    expect({ code: result.code, error: result.error?.name, reported, isAborted }).toEqual({
        code: ExportResultCode.FAILED,
        error: "TimeoutError",
        reported: [],
        isAborted: true,
    });
});

test("post per signal", async () => {
    // record each request the target's fetch posts
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const posted: { url: string; method: string | undefined; type: string | null }[] = [];
    const exporter = OtlpExporter.http(
        {
            endpoint: "http://machine.test/observability",
            fetch: async (request) => {
                posted.push({
                    url: request.url,
                    method: request.method,
                    type: request.headers.get("content-type"),
                });

                return new Response(null, { status: 200 });
            },
            environment,
        },
        (error) => {
            throw error;
        },
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // log once and export it
    try {
        TelemetryScope.of(source, telemetry).log.info("example.note.saved", { length: 5 });
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // post the logs below the endpoint as OTLP/JSON
    expect(posted).toEqual([
        {
            url: "http://machine.test/observability/v1/logs",
            method: "POST",
            type: "application/json",
        },
    ]);
});

test("export database timings without their tables", async () => {
    // record a statement's timing, its table's rows and a controller's pass
    await using simulation = testSimulation();
    const points: { readonly name: string; readonly kind: string; readonly hasTable: boolean }[] =
        [];
    const Metrics = schema.looseObject({
        resourceMetrics: schema.array(
            schema.looseObject({
                scopeMetrics: schema.array(
                    schema.looseObject({
                        metrics: schema.array(schema.looseObject({ name: schema.string() })),
                    }),
                ),
            }),
        ),
    });
    const exporter = new OtlpExporter(
        async (_, body) => {
            const { resourceMetrics } = Metrics.parse(JSON.parse(new TextDecoder().decode(body)));
            const metrics = resourceMetrics.flatMap(({ scopeMetrics }) =>
                scopeMetrics.flatMap((each) => each.metrics),
            );
            points.push(
                ...metrics.map((metric) => ({
                    name: metric.name,
                    kind: Object.keys(metric).at(-1) ?? "none",
                    hasTable: JSON.stringify(metric).includes("db.collection.name"),
                })),
            );
        },
        (error) => {
            throw error;
        },
    );
    const provider = new OtlpMetricExporter(exporter).provider(resourceFromAttributes({}));
    const meter = provider.getMeter("test");
    const attributes = { "db.operation.name": "SELECT", "db.collection.name": "note" };
    meter.createHistogram("db.client.operation.duration").record(1, attributes);
    meter.createCounter("destack.db.rows").add(1, attributes);
    meter.createCounter("destack.controller.wakes").add(1);
    await simulation.wait(provider.forceFlush());
    await provider.shutdown();

    // expect the timing without its table, and nothing of the rows
    expect(points).toEqual([
        { name: "db.client.operation.duration", kind: "exponentialHistogram", hasTable: false },
        { name: "destack.controller.wakes", kind: "sum", hasTable: false },
    ]);
});

test("retry an unavailable receiver", async () => {
    // answer with these statuses or failures, on a clock that records waits
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const clock = new InstantClock(0);
    const { waits } = clock;
    const statuses = (answers: (number | Error)[]) => {
        const posted: (number | string)[] = [];
        const target = {
            endpoint: "http://machine.test/observability",
            fetch: async () => {
                const answer = answers[posted.length] ?? 200;
                if (answer instanceof Error) {
                    posted.push(answer.message);
                    throw answer;
                }
                posted.push(answer);

                return new Response(null, { status: answer });
            },
            environment: { clock, random: environment.random, network: environment.network },
        };

        return { posted, target };
    };
    const body = new TextEncoder().encode("{}");
    const unavailable = statuses([503, 503]);
    await OtlpExporter.post(unavailable.target, "logs", body, new AbortController().signal);
    const malformed = statuses([400]);
    const refused = await OtlpExporter.post(
        malformed.target,
        "logs",
        body,
        new AbortController().signal,
    ).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    const lost = statuses([
        Failure.error(Failure.http("SERVICE_UNAVAILABLE", "space is unavailable")),
    ]);
    await OtlpExporter.post(lost.target, "logs", body, new AbortController().signal);
    const broken = statuses([new TypeError("request is malformed")]);
    const thrown = await OtlpExporter.post(
        broken.target,
        "logs",
        body,
        new AbortController().signal,
    ).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));

    // retry 503s and transient failures, and refuse the rest
    expect({
        unavailable: unavailable.posted,
        waited: waits.length,
        malformed: malformed.posted,
        refused,
        lost: lost.posted,
        broken: broken.posted,
        thrown,
    }).toEqual({
        unavailable: [503, 503, 200],
        waited: 3,
        malformed: [400],
        refused: "otlp 'logs' export failed with 400: ''",
        lost: ["space is unavailable", 200],
        broken: ["request is malformed"],
        thrown: "request is malformed",
    });
});

test("resolve exported exception stack traces", async () => {
    // export a raw exception record, then resolve its frames at the receiver
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const delivered: unknown[] = [];
    const exporter = new OtlpExporter(
        async (signal, body) => {
            if (signal === "logs") {
                delivered.push(JSON.parse(new TextDecoder().decode(body)));
            }
        },
        (error) => {
            throw error;
        },
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // capture an exception thrown in the package
    const error = new RangeError("page 9 of 3");
    error.stack =
        "RangeError: page 9 of 3\n    at Note.render (file:///srv/output/workload.js:12:34)";
    try {
        TelemetryScope.of(source, telemetry).captureException(error);
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // resolve the exported raw stack trace through OtlpExport.resolve
    const resolved = await new OtlpExport("logs", delivered[0]).resolve(async (frames) =>
        frames.map((frame) => ({ ...frame, path: "src/note.ts", line: 7, column: 3 })),
    );
    delivered[0] = resolved.body;

    // keep the resolved frames beside the raw trace
    const frames = [
        {
            function: "Note.render",
            file: "file:///srv/output/workload.js",
            line: 7,
            column: 3,
            isInApp: true,
            path: "src/note.ts",
        },
    ];
    const [{ resourceLogs }] = schema.tuple([LogsRequest]).parse(delivered);
    const attributes = resourceLogs[0].scopeLogs[0].logRecords[0].attributes;
    expect(attributes.find(({ key }) => key === "destack.exception.frames")).toEqual({
        key: "destack.exception.frames",
        value: { stringValue: JSON.stringify(frames) },
    });
});
