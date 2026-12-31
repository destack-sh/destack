import { testSimulation } from "@destack/test/world";
import { TelemetryScope } from "../scope/index.ts";
import { expect, expectTypeOf, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { startTelemetry } from "../bun/index.ts";
import { OtlpExporter } from "../otlp/index.ts";
import { exceptionAttributes, markCaptured } from "./scope.ts";
import { OtlpMetricExporter } from "../otlp/index.ts";

/** The instrumented package. */
const source = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
};

/** The metrics of an export request, by name. */
const Exported = schema.looseObject({
    resourceMetrics: schema.array(
        schema.looseObject({
            scopeMetrics: schema.array(
                schema.looseObject({
                    metrics: schema.array(
                        schema.looseObject({
                            name: schema.string(),
                            unit: schema.string(),
                            sum: schema
                                .looseObject({
                                    dataPoints: schema.array(
                                        schema.looseObject({
                                            attributes: schema.array(schema.unknown()),
                                            asDouble: schema.number().exactOptional(),
                                        }),
                                    ),
                                })
                                .exactOptional(),
                        }),
                    ),
                }),
            ),
        }),
    ),
});

test("declare typed metrics", async () => {
    // collect the metrics each export carries
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const metrics: unknown[] = [];
    const exporter = new OtlpExporter(
        async (signal, body) => {
            if (signal === "metrics") {
                const request = Exported.parse(JSON.parse(new TextDecoder().decode(body)));
                for (const group of request.resourceMetrics) {
                    for (const scope of group.scopeMetrics) {
                        metrics.push(
                            ...scope.metrics.map((metric) => ({
                                name: metric.name,
                                unit: metric.unit,
                                points: metric.sum?.dataPoints.map((point) => [
                                    point.attributes,
                                    point.asDouble,
                                ]),
                            })),
                        );
                    }
                }
            }
        },
        (error) => {
            throw error;
        },
        environment.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // count saves by notebook, refusing undeclared values and attributes at compile time
    try {
        const saves = TelemetryScope.of(source, telemetry).metric.counter("note.saves", {
            unit: "{save}",
            attributes: { notebook: ["personal", "shared"] },
        });
        saves.add(2, { notebook: "shared" });
        expectTypeOf<{ notebook: "shared" }>().toExtend<Parameters<typeof saves.add>[1]>();
        expectTypeOf<{ notebook: "archive" }>().not.toExtend<Parameters<typeof saves.add>[1]>();
        expectTypeOf<{ folder: "inbox" }>().not.toExtend<Parameters<typeof saves.add>[1]>();
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // export the counter with its unit and the declared attribute
    expect(metrics).toEqual([
        {
            name: "note.saves",
            unit: "{save}",
            points: [[[{ key: "notebook", value: { stringValue: "shared" } }], 2]],
        },
    ]);
});

/** The log records of an export request with their attributes. */
const ExportedLogs = schema.looseObject({
    resourceLogs: schema.array(
        schema.looseObject({
            scopeLogs: schema.array(
                schema.looseObject({
                    logRecords: schema.array(
                        schema.looseObject({
                            eventName: schema.string(),
                            severityText: schema.string().exactOptional(),
                            attributes: schema.array(
                                schema.object({
                                    key: schema.string(),
                                    value: schema.looseObject({
                                        stringValue: schema.string().exactOptional(),
                                        boolValue: schema.boolean().exactOptional(),
                                        arrayValue: schema.unknown().exactOptional(),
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

test("capture handled failures", async () => {
    // collect the records each export carries, without stack traces
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const records: unknown[] = [];
    const exporter = new OtlpExporter(
        async (signal, body) => {
            if (signal === "logs") {
                const request = ExportedLogs.parse(JSON.parse(new TextDecoder().decode(body)));
                for (const record of request.resourceLogs.flatMap((group) =>
                    group.scopeLogs.flatMap((scope) => scope.logRecords),
                )) {
                    records.push([
                        record.eventName,
                        record.severityText,
                        Object.fromEntries(
                            record.attributes
                                .filter(
                                    (attribute) =>
                                        attribute.key !== "exception.stacktrace" &&
                                        attribute.key !== "code.stacktrace",
                                )
                                .map((attribute) => [
                                    attribute.key,
                                    attribute.value.stringValue ??
                                        attribute.value.boolValue ??
                                        attribute.value.arrayValue,
                                ]),
                        ),
                    ]);
                }
            }
        },
        (error) => {
            throw error;
        },
        environment.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // capture a handled failure with a tag, a refusal of its caller, and a warning message with its own fingerprint
    try {
        const scope = TelemetryScope.of(source, telemetry);
        const failure = new RangeError("page 9 of 3");
        scope.captureException(failure, { tags: { feature: "export" } });

        // capture the failure again where it escapes, and a failure its answering service captured
        scope.captureException(failure, { isEscaped: true });
        const answered = new Error("internal server error");
        markCaptured(answered);
        scope.captureException(answered, { isEscaped: true });
        scope.captureException(
            Object.assign(new Error("note is gone"), {
                audience: "caller",
                toCallError: () => ({
                    code: "NOT_FOUND" as const,
                    reason: "NOTE_NOT_FOUND",
                    domain: "@example/notes",
                    message: "note is gone",
                }),
            }),
        );

        // capture a transient failure
        scope.captureException(
            Object.assign(new Error("notes are unavailable"), {
                audience: "caller",
                toCallError: () => ({
                    code: "SERVICE_UNAVAILABLE" as const,
                    reason: "NOTES_UNAVAILABLE",
                    domain: "@example/notes",
                    message: "notes are unavailable",
                }),
            }),
        );

        // capture a failure wrapping a refusal, which names the refusal's code and reason
        const refused = Object.assign(new Error("note is locked"), {
            audience: "caller",
            toCallError: () => ({
                code: "CONFLICT" as const,
                reason: "NOTE_LOCKED",
                domain: "@example/notes",
                message: "note is locked",
            }),
        });
        scope.captureException(new Error("could not save the note", { cause: refused }));
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // record each failure once at its level, a transient one as a warning
    expect(records).toEqual([
        [
            "exception",
            "ERROR",
            {
                "error.type": "RangeError",
                "exception.type": "RangeError",
                "exception.message": "page 9 of 3",
                "exception.escaped": false,
                "tag.feature": "export",
            },
        ],
        [
            "exception",
            "ERROR",
            {
                "error.type": "NOT_FOUND",
                "destack.error.reason": "NOTE_NOT_FOUND",
                "exception.type": "Error",
                "exception.message": "note is gone",
                "exception.escaped": false,
            },
        ],
        [
            "exception",
            "WARN",
            {
                "error.type": "SERVICE_UNAVAILABLE",
                "destack.error.reason": "NOTES_UNAVAILABLE",
                "exception.type": "Error",
                "exception.message": "notes are unavailable",
                "exception.escaped": false,
            },
        ],
        [
            "exception",
            "ERROR",
            {
                "error.type": "CONFLICT",
                "destack.error.reason": "NOTE_LOCKED",
                "exception.type": "Error",
                "exception.message": "could not save the note",
                "exception.escaped": false,
            },
        ],
    ]);
});

test("record visits and actions", async () => {
    // collect each export's records with their string attributes
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const records: unknown[] = [];
    const exporter = new OtlpExporter(
        async (signal, body) => {
            if (signal === "logs") {
                const request = ExportedLogs.parse(JSON.parse(new TextDecoder().decode(body)));
                for (const record of request.resourceLogs.flatMap((group) =>
                    group.scopeLogs.flatMap((scope) => scope.logRecords),
                )) {
                    records.push([
                        record.eventName,
                        Object.fromEntries(
                            record.attributes.map((attribute) => [
                                attribute.key,
                                attribute.value.stringValue,
                            ]),
                        ),
                    ]);
                }
            }
        },
        (error) => {
            throw error;
        },
        environment.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        environment,
    );

    // record a visit and an action, then try a log record outside the package's scope
    let refused: unknown;
    try {
        const scope = TelemetryScope.of(source, telemetry);
        scope.visit("/notes/:id", { path: "/notes/1" });
        scope.track("note.shared", { audience: "space" });
        try {
            scope.log.info("destack.view.visited");
        } catch (error) {
            refused = error instanceof Error ? error.message : error;
        }
        await telemetry.flush();
    } finally {
        await telemetry.shutdown();
    }

    // keep the route and path of the visit, the action's name beside its properties, and refuse the log record
    expect({ records, refused }).toEqual({
        records: [
            [
                "destack.view.visited",
                {
                    "url.template": "/notes/:id",
                    "url.path": "/notes/1",
                },
            ],
            ["destack.action.taken", { audience: "space", "destack.action.name": "note.shared" }],
        ],
        refused: "log record names start with 'example.': 'destack.view.visited'",
    });
});

test("describe failures with causes", () => {
    // describe a failure caused by a failure caused by a value
    const root = new TypeError("socket closed", { cause: { code: "ECONNRESET" } });
    const failure = new Error("sync failed", { cause: root });

    // write each cause's stack below the failure's, a value cause as its JSON
    expect(exceptionAttributes(failure, true)).toEqual({
        "error.type": "Error",
        "exception.type": "Error",
        "exception.message": "sync failed",
        "exception.stacktrace": [
            failure.stack,
            `Caused by: ${root.stack}`,
            'Caused by: {"code":"ECONNRESET"}',
        ].join("\n"),
        "exception.escaped": true,
    });
});

test("skip records below the lowest level", () => {
    // log at info, then at debug
    const simulation = testSimulation({ seed: 1, start: Date.UTC(2026, 9, 24) });
    const scope = TelemetryScope.of(source, simulation.telemetry);
    scope.log.debug("example.detail", { phase: "hidden" });
    scope.log.info("example.started", { phase: "default" });
    simulation.telemetry.level = "debug";
    scope.log.debug("example.detail", { phase: "shown" });

    expect(
        simulation.telemetry.logs.map(({ eventName, attributes }) => [eventName, attributes]),
    ).toEqual([
        ["example.started", { phase: "default" }],
        ["example.detail", { phase: "shown" }],
    ]);
});
