import { testSimulation } from "@destack/test/world";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { OtlpExporter, OtlpMetricExporter, OtlpMetricsRequest } from "../otlp/index.ts";
import { Telemetry } from "../sdk/index.ts";
import { observeProcess } from "./bun.ts";

/** The package directory, whose preload a child process runs with. */
const root = fileURLToPath(new URL("../..", import.meta.url));

/** The time an event loop's timer runs in at least twice. */
const TIMER_RUNS_MILLISECONDS = 60;

/** A process that writes each logs export to its output and fails as its environment asks. */
const failing = `
import { BunEnvironment } from ${JSON.stringify(fileURLToPath(import.meta.resolve("@destack/environment/bun")))};
import { startTelemetry } from ${JSON.stringify(fileURLToPath(new URL("index.ts", import.meta.url)))};
import { OtlpExporter, OtlpMetricExporter } from ${JSON.stringify(fileURLToPath(new URL("../otlp/index.ts", import.meta.url)))};

const exporter = new OtlpExporter(async (signal, body) => {
    if (signal === "logs") {
        process.stdout.write(new TextDecoder().decode(body) + "\\n");
    }
}, () => {}, BunEnvironment.system.clock);
await startTelemetry(exporter.options({ name: "@example/notes", version: "2026.9.0" }, { local: undefined, meters: (resource) => new OtlpMetricExporter(exporter).provider(resource) }), BunEnvironment.system);
if (process.env.FAILURE === "rejection") {
    void Promise.reject(new TypeError("note sync rejected"));
} else {
    setTimeout(() => {
        throw new RangeError("note index out of range");
    });
}
`;

/** Run the failing process to its end. */
async function fail(failure: "exception" | "rejection") {
    // run the process from a world, its output and errors piped
    await using simulation = testSimulation();
    const { process } = simulation.environment("test");
    const child = process.spawn([process.executable, "-e", failing], {
        workingDirectory: root,
        variables: { ...process.variables, FAILURE: failure },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [output, errors, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);

    // set aside the host's times, ids and stacks
    const reported =
        failure === "exception"
            ? "RangeError: note index out of range"
            : "TypeError: note sync rejected";

    return {
        code,
        exports: output
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => hostless(JSON.parse(line))),
        isReported: errors.split("\n").some((line) => line.trim() === reported),
    };
}

/** The keys of the host's times and generated ids, which change on every run. */
const HOST_KEYS = new Set(["timeUnixNano", "observedTimeUnixNano", "traceId", "spanId"]);

/** The attributes whose values the host generates. */
const HOST_ATTRIBUTES = new Set(["exception.stacktrace", "session.id", "process.creation.time"]);

/** Set aside the parts of an export the host generates, keeping every other field as written. */
function hostless(value: unknown): unknown {
    // keep scalars, and walk arrays
    if (typeof value !== "object" || value === null) {
        return value;
    } else if (Array.isArray(value)) {
        return value.map(hostless);
    }
    // mark a generated attribute's value
    else if ("key" in value && HOST_ATTRIBUTES.has(String(value.key))) {
        return { ...value, value: "<host>" };
    }
    // mark the generated times and ids of an object, walking the rest
    else {
        return Object.fromEntries(
            Object.entries(value).map(([key, field]) => [
                key,
                HOST_KEYS.has(key) ? "<host>" : hostless(field),
            ]),
        );
    }
}

test("export uncaught failures", async () => {
    expect([await fail("exception"), await fail("rejection")]).toMatchInlineSnapshot(`
      [
        {
          "code": 1,
          "exports": [
            {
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
                        "value": "<host>",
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
                              "key": "error.type",
                              "value": {
                                "stringValue": "RangeError",
                              },
                            },
                            {
                              "key": "exception.type",
                              "value": {
                                "stringValue": "RangeError",
                              },
                            },
                            {
                              "key": "exception.message",
                              "value": {
                                "stringValue": "note index out of range",
                              },
                            },
                            {
                              "key": "exception.stacktrace",
                              "value": "<host>",
                            },
                            {
                              "key": "exception.escaped",
                              "value": {
                                "boolValue": true,
                              },
                            },
                          ],
                          "body": {},
                          "droppedAttributesCount": 0,
                          "eventName": "exception",
                          "observedTimeUnixNano": "<host>",
                          "severityNumber": 17,
                          "severityText": "ERROR",
                          "timeUnixNano": "<host>",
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
          ],
          "isReported": true,
        },
        {
          "code": 1,
          "exports": [
            {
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
                        "value": "<host>",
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
                              "key": "error.type",
                              "value": {
                                "stringValue": "TypeError",
                              },
                            },
                            {
                              "key": "exception.type",
                              "value": {
                                "stringValue": "TypeError",
                              },
                            },
                            {
                              "key": "exception.message",
                              "value": {
                                "stringValue": "note sync rejected",
                              },
                            },
                            {
                              "key": "exception.stacktrace",
                              "value": "<host>",
                            },
                            {
                              "key": "exception.escaped",
                              "value": {
                                "boolValue": true,
                              },
                            },
                          ],
                          "body": {},
                          "droppedAttributesCount": 0,
                          "eventName": "exception",
                          "observedTimeUnixNano": "<host>",
                          "severityNumber": 17,
                          "severityText": "ERROR",
                          "timeUnixNano": "<host>",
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
          ],
          "isReported": true,
        },
      ]
    `);
});

test("export process CPU time, memory and event loop delay", async () => {
    // observe the process and export its metrics once
    const bodies: string[] = [];
    const source = { name: "@example/notes", version: "2026.9.0" };
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const exporter = new OtlpExporter(
        async (signal, body) => {
            if (signal === "metrics") {
                bodies.push(new TextDecoder().decode(body));
            }
        },
        () => {},
        environment.clock,
    );
    const telemetry = new Telemetry(
        exporter.options(source, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        new AsyncLocalStorageContextManager(),
        {},
        environment,
    );
    observeProcess(telemetry, source, testHost());
    await testHost().clock.sleep(TIMER_RUNS_MILLISECONDS);
    await telemetry.flush();
    await telemetry.shutdown();

    // read each exported sum or gauge with its unit, temporality, attributes and whether it measured anything
    const exported = OtlpMetricsRequest.parse(JSON.parse(present(bodies[0], "a metrics export")));
    const metrics = exported.resourceMetrics
        .flatMap((group) => group.scopeMetrics)
        .flatMap((scoped) => scoped.metrics)
        .map(({ name, unit, sum, gauge }) => {
            const { dataPoints } = present(sum ?? gauge, `the ${name} sum or gauge`);
            const first = present(dataPoints[0], `the first point of ${name}`);
            const value = first.asDouble ?? Number(present(first.asInt, `the value of ${name}`));

            return {
                name,
                unit,
                temporality: sum?.aggregationTemporality,
                attributes: dataPoints.map((point) =>
                    point.attributes.map((each) => [each.key, each.value?.stringValue]),
                ),
                isMeasured: value > 0,
            };
        });

    // expect the CPU time by mode, the resident memory and the event loop's delay
    expect(metrics).toEqual([
        {
            name: "process.cpu.time",
            unit: "s",
            temporality: 1,
            attributes: [[["cpu.mode", "user"]], [["cpu.mode", "system"]]],
            isMeasured: true,
        },
        {
            name: "process.memory.usage",
            unit: "By",
            temporality: 1,
            attributes: [[]],
            isMeasured: true,
        },
        {
            name: "process.eventloop.delay.max",
            unit: "s",
            temporality: undefined,
            attributes: [[]],
            isMeasured: true,
        },
    ]);
});
