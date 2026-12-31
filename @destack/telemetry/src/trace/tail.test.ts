import { testSimulation } from "@destack/test/world";
import { type Clock, RatioSampler } from "@destack/environment";
import { TelemetryScope } from "../scope/index.ts";
import { expect, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { startTelemetry } from "../bun/index.ts";
import { OtlpExporter } from "../otlp/index.ts";
import { TailSampler } from "./tail.ts";
import { TelemetryMeterProvider } from "../sdk/index.ts";

/** The instrumented package. */
const source = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-000000000001"),
    name: "@example/notes",
    version: "2026.9.0",
};

/** A named span or log record. */
const NamedItem = schema.looseObject({
    name: schema.string().exactOptional(),
    eventName: schema.string().exactOptional(),
});

/** The span and log record names an export request carries. */
const Named = schema.looseObject({
    resourceSpans: schema
        .array(
            schema.looseObject({
                scopeSpans: schema.array(schema.looseObject({ spans: schema.array(NamedItem) })),
            }),
        )
        .exactOptional(),
    resourceLogs: schema
        .array(
            schema.looseObject({
                scopeLogs: schema.array(
                    schema.looseObject({ logRecords: schema.array(NamedItem) }),
                ),
            }),
        )
        .exactOptional(),
});

/** Run work under a tail sampler behind a sampler that keeps no trace by ratio. */
async function exportThroughTail(
    work: (scope: TelemetryScope, clock: Clock) => Promise<void>,
): Promise<string[]> {
    // export through a tail sampler behind a sampler keeping no trace by ratio, in a world
    await using simulation = testSimulation();
    const environment = simulation.environment("test");
    const exported: string[] = [];
    const exporter = new OtlpExporter(
        async (_, body) => {
            const request = Named.parse(JSON.parse(new TextDecoder().decode(body)));
            for (const group of request.resourceSpans ?? []) {
                exported.push(
                    ...group.scopeSpans.flatMap((scope) =>
                        scope.spans.map((span) => `span ${span.name}`),
                    ),
                );
            }
            for (const group of request.resourceLogs ?? []) {
                exported.push(
                    ...group.scopeLogs.flatMap((scope) =>
                        scope.logRecords.map((record) => `log ${record.eventName}`),
                    ),
                );
            }
        },
        (error) => {
            throw error;
        },
        environment.clock,
    );
    const telemetry = await startTelemetry(
        {
            name: source.name,
            version: source.version,
            level: "debug",
            signals: (meters) => {
                const tail = new TailSampler(
                    new BatchSpanProcessor({ exporter: exporter.traces }),
                    new BatchLogRecordProcessor({ exporter: exporter.logs }),
                    meters,
                    20,
                );

                return {
                    traces: { sampler: new RatioSampler(0), spanProcessors: [tail.spans] },
                    logs: { processors: [tail.logs] },
                };
            },
            meters: () => TelemetryMeterProvider.none(),
            report: (error) => {
                throw error;
            },
        },
        environment,
    );

    // run the work and export what the sampler keeps
    try {
        await simulation.wait(work(TelemetryScope.of(source, telemetry), environment.clock));
        await simulation.wait(telemetry.flush());
    } finally {
        await telemetry.shutdown();
    }

    return exported;
}

test("keep visits and actions of dropped traces", async () => {
    // visit a view and take an action in a quiet trace
    const exported = await exportThroughTail(async ({ log, span, track, visit }) => {
        await span("quiet", {}, () => {
            log.info("example.quiet.saved");
            visit("/pages");
            track("page.archived");
        });
    });

    expect(exported.toSorted()).toEqual(["log destack.action.taken", "log destack.view.visited"]);
});

test("keep failed and slow traces", async () => {
    // run a quiet trace, a failed one, a slow one and a quiet one with a warning, and log outside any trace
    const exported = await exportThroughTail(async ({ log, span }, clock) => {
        await span("quiet", {}, () => log.info("example.quiet.saved"));
        await span("failed", {}, () => {
            log.info("example.failed.started");
            throw new Error("broken");
        }).catch(() => {});
        await span("slow", {}, async () => {
            log.debug("example.slow.waiting");
            await clock.sleep(30);
        });
        await span("warned", {}, () => log.warn("example.warned.conflict"));
        log.info("example.outside.started");
    });

    // keep the failed and slow traces whole, the warning without its span, and the record outside traces
    expect(exported.toSorted()).toEqual(
        [
            "span failed",
            "log example.failed.started",
            "span slow",
            "log example.slow.waiting",
            "log example.warned.conflict",
            "log example.outside.started",
        ].toSorted(),
    );
});

test("keep the slow and failed steps of lasting work", async () => {
    // run lasting, slow and failed work
    const exported = await exportThroughTail(async ({ span }, clock) => {
        async function* pages(step: () => Promise<unknown>) {
            yield "one";
            await clock.sleep(30);
            await step();
        }
        const read = async (name: string, step: () => Promise<unknown>) => {
            const followed = await span(name, {}, () => pages(step), { isDetached: true });
            for await (const page of followed) {
                expect(page).toBe("one");
            }
        };
        await read("stream", async () => undefined);
        await span("pass", {}, () => clock.sleep(30), { isLasting: true });
        await span(
            "busy",
            {},
            async () => {
                await span("step", {}, () => clock.sleep(30));
            },
            { isLasting: true },
        );
        await read("broken", () => Promise.reject(new Error("broken"))).catch(() => {});
    });

    // keep the slow step and the failed stream
    expect(exported.toSorted()).toEqual([
        "span broken",
        "span broken.open",
        "span busy",
        "span step",
    ]);
});

test("bound failed traces", async () => {
    // run a failed trace with more child spans and records than an undecided trace buffers
    const exported = await exportThroughTail(async ({ log, span }) => {
        await span("failed", {}, async () => {
            for (let index = 0; index < 1001; index += 1) {
                await span("child", {}, () => log.info("example.child.saved"));
            }
            throw new Error("broken");
        }).catch(() => {});
    });

    // keep the root beside the first thousand children and records
    const counts = Object.groupBy(exported, (name) => name);
    expect(
        Object.fromEntries(Object.entries(counts).map(([name, all]) => [name, all?.length])),
    ).toEqual({
        "span child": 1000,
        "log example.child.saved": 1000,
        "span failed": 1,
    });
});

test("release traces whose child outlives its root", async () => {
    // run a stream, then more quiet traces than the sampler follows, each with a late child
    const exported = await exportThroughTail(async ({ span }, clock) => {
        const ended = Promise.withResolvers<void>();
        const stream = span("stream", {}, () => ended.promise);
        for (let index = 0; index < 1001; index += 1) {
            const child = Promise.withResolvers<void>();
            await span("quiet", {}, () => {
                clock
                    .sleep(1)
                    .then(() => span("late", {}, () => child.resolve()))
                    .catch(child.reject);
            });
            await child.promise;
        }
        await clock.sleep(30);
        ended.resolve();
        await stream;
    });

    // expect the slow stream, which no quiet trace pushed out
    expect(exported).toEqual(["span stream"]);
});

test("keep slow traces", async () => {
    // run a root that turns slow, then ends more children than a pending trace buffers
    const exported = await exportThroughTail(async ({ span }, clock) => {
        await span("stream", {}, async () => {
            await clock.sleep(30);
            for (let index = 0; index < 1500; index += 1) {
                await span("page", {}, () => undefined);
            }
        });
    });

    // keep the root and every child, as the trace was kept at its first slow child
    const counts = Object.groupBy(exported, (name) => name);
    expect(
        Object.fromEntries(Object.entries(counts).map(([name, all]) => [name, all?.length])),
    ).toEqual({ "span page": 1500, "span stream": 1 });
});
