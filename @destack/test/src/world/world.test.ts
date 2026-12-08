import type {} from "@destack/package/import-meta";
import { TelemetryScope } from "@destack/telemetry";
import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import { testHost } from "../host/index.ts";
import { testSimulation, traceFailure } from "./world.ts";

test("trace a failed test with its world's work in flight", async () => {
    // leave a span running in a world
    const simulation = testSimulation();
    const scope = TelemetryScope.of(import.meta.destack.package, simulation.telemetry);
    const span = scope.tracer.startSpan("destack.test.waiting", { attributes: { step: 3 } });

    // expect the trace's last log record to list the span, its host time left out
    const file = await traceFailure(simulation, "trace a failed test", 7);
    const text = await testHost().files.readTextFile(file);
    span.end();
    const [, logs = ""] = text.trimEnd().split("\n");
    const record = records(logs).at(-1);
    expect([file.split("/").slice(-4).join("/"), record]).toEqual([
        ".destack/test/trace/trace-a-failed-test-7.otlp.jsonl",
        {
            timeUnixNano: "1790812800000000000",
            observedTimeUnixNano: "1790812800000000000",
            severityNumber: 13,
            severityText: "WARN",
            body: {},
            eventName: "destack.test.failed",
            attributes: [
                { key: "destack.simulation.pending", value: { arrayValue: { values: [] } } },
                {
                    key: "destack.simulation.running",
                    value: {
                        arrayValue: {
                            values: [
                                { stringValue: 'destack.test.waiting {"step":3} running N ms' },
                            ],
                        },
                    },
                },
            ],
            droppedAttributesCount: 0,
        },
    ]);
});

/** The log records of an OTLP/JSON logs line. */
const LogsLine = schema.looseObject({
    resourceLogs: schema.array(
        schema.looseObject({
            scopeLogs: schema.array(
                schema.looseObject({ logRecords: schema.array(schema.unknown()) }),
            ),
        }),
    ),
});

/** Read the log records of an OTLP/JSON logs line, each running span's host time replaced by N. */
function records(line: string): unknown[] {
    const text = line.replaceAll(/ running \d+ ms/gu, " running N ms");
    const { resourceLogs } = LogsLine.parse(JSON.parse(text));

    return resourceLogs.flatMap((resource) =>
        resource.scopeLogs.flatMap((each) => each.logRecords),
    );
}
